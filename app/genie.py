"""Read-only Databricks Genie conversations protected by Cloudflare Access."""
import base64
import hashlib
import hmac
import json
import re
import time
from urllib.parse import quote, urlsplit

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

router = APIRouter(prefix="/ai/genie", tags=["Genie"])


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def unb64(value):
    if not re.fullmatch(r"[A-Za-z0-9_-]+", value):
        raise ValueError("Invalid encoding")
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def binding(env, name):
    value = getattr(env, name, None) if env is not None else None
    return value if isinstance(value, str) else ""


async def fetch_json(url, *, method="GET", headers=None, body=None):
    from js import fetch, Object
    from pyodide.ffi import to_js
    options = {"method": method, "headers": headers or {}, "redirect": "manual"}
    if body is not None:
        options["body"] = body
    try:
        response = await fetch(url, to_js(options, dict_converter=Object.fromEntries))
        if not response.ok:
            print(f"Genie: {response.status} fra {url}")
            raise HTTPException(502, "Forbindelsen til AI-tjenesten kunne ikke gennemføres.")
        data = await response.json()
        return data.to_py() if hasattr(data, "to_py") else data
    except HTTPException:
        raise
    except Exception as exc:
        print(f"Genie-fejl mod {url}: {exc!r}")
        raise HTTPException(502, "Forbindelsen til AI-tjenesten kunne ikke gennemføres.") from None
        

def verify_access_token(token, keys, issuer, audience, now=None):
    """Verify an Access assertion against the published RSA signing keys."""
    try:
        if len(token) > 16000:
            raise ValueError()
        head, payload, signature = token.split(".")
        header, claims = json.loads(unb64(head)), json.loads(unb64(payload))
        if header.get("alg") != "RS256" or not header.get("kid"):
            raise ValueError()
        key = next(k for k in keys if k.get("kid") == header["kid"] and k.get("kty") == "RSA"
                   and k.get("use", "sig") == "sig" and k.get("alg", "RS256") == "RS256")
        n, e = int.from_bytes(unb64(key["n"]), "big"), int.from_bytes(unb64(key["e"]), "big")
        sig = unb64(signature)
        size = (n.bit_length() + 7) // 8
        if n.bit_length() < 2048 or len(sig) != size or int.from_bytes(sig, "big") >= n or e < 3:
            raise ValueError()
        decoded = pow(int.from_bytes(sig, "big"), e, n).to_bytes(size, "big")
        digest = bytes.fromhex("3031300d060960864801650304020105000420") + hashlib.sha256(f"{head}.{payload}".encode("ascii")).digest()
        expected = b"\x00\x01" + b"\xff" * (size - len(digest) - 3) + b"\x00" + digest
        if not hmac.compare_digest(decoded, expected):
            raise ValueError()
        now = time.time() if now is None else now
        aud = claims.get("aud", [])
        if isinstance(aud, str):
            aud = [aud]
        if (claims.get("iss") != issuer or audience not in aud or
                not isinstance(claims.get("exp"), (int, float)) or claims["exp"] <= now or
                claims.get("nbf", 0) > now or not isinstance(claims.get("sub"), str) or not claims["sub"]):
            raise ValueError()
        return claims["sub"]
    except (ValueError, KeyError, TypeError, StopIteration, OverflowError, AttributeError):
        raise HTTPException(401, "Log ind igen for at bruge AI.") from None


async def identity(request: Request):
    env = request.scope.get("env")
    domain = binding(env, "CF_ACCESS_TEAM_DOMAIN").removeprefix("https://").rstrip("/").lower()
    aud = binding(env, "CF_ACCESS_AUD")
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com", domain) or not aud:
        raise HTTPException(503, "AI kræver opsætning af adgangsbeskyttelse.")
    token = request.headers.get("cf-access-jwt-assertion", "")
    if not token:
        raise HTTPException(401, "Log ind igen for at bruge AI.")
    if request.method == "POST" and request.headers.get("origin", "") != f"{request.url.scheme}://{request.url.netloc}":
        raise HTTPException(403, "Anmodningen blev afvist.")
    issuer = f"https://{domain}"
    keys = await fetch_json(issuer + "/cdn-cgi/access/certs")
    return verify_access_token(token, keys.get("keys", []), issuer, aud)


def configuration(env):
    host = binding(env, "DATABRICKS_HOST").rstrip("/")
    try:
        parsed = urlsplit(host)
        hostname = parsed.hostname or ""
        if (parsed.scheme != "https" or parsed.netloc != hostname or parsed.path or parsed.query or parsed.fragment or
                not re.fullmatch(r"[a-z0-9][a-z0-9.-]*\.(?:cloud\.databricks\.com|gcp\.databricks\.com|azuredatabricks\.net)", hostname)):
            return None
    except ValueError:
        return None
    client = binding(env, "DATABRICKS_CLIENT_ID")
    secret = binding(env, "DATABRICKS_CLIENT_SECRET")
    space = binding(env, "DATABRICKS_GENIE_SPACE_ID")
    if not client or not secret or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", space):
        return None
    return host, client, secret, space


def require_config(env):
    config = configuration(env)
    if not config:
        raise HTTPException(503, "Databricks Genie er endnu ikke sat op.")
    return config


async def api(config, method, path, body=None):
    host, client, secret, space = config
    basic = base64.b64encode(f"{client}:{secret}".encode()).decode()
    token = await fetch_json(host + "/oidc/v1/token", method="POST",
        headers={"Authorization": "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded"},
        body="grant_type=client_credentials&scope=all-apis")
    access = token.get("access_token")
    if not isinstance(access, str) or not access:
        raise HTTPException(502, "Databricks-login mislykkedes.")
    return await fetch_json(host + "/api/2.0/genie/spaces/" + quote(space, safe="") + path,
        method=method, headers={"Authorization": "Bearer " + access, "Content-Type": "application/json"},
        body=json.dumps(body) if body is not None else None)


def seal(subject, space, conversation, message, secret):
    data = b64(json.dumps([subject, space, conversation, message, int(time.time()) + 3600],
                          separators=(",", ":")).encode())
    sig = b64(hmac.new(secret.encode(), ("genie-session-v1:" + data).encode(), hashlib.sha256).digest())
    return data + "." + sig


def unseal(token, subject, space, secret):
    try:
        data, sig = token.split(".")
        expected = b64(hmac.new(secret.encode(), ("genie-session-v1:" + data).encode(), hashlib.sha256).digest())
        if not hmac.compare_digest(sig, expected):
            raise ValueError()
        owner, target, conversation, message, expires = json.loads(unb64(data))
        if owner != subject or target != space or expires <= time.time():
            raise ValueError()
        if not all(isinstance(x, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", x) for x in (conversation, message)):
            raise ValueError()
        return conversation, message
    except (ValueError, TypeError, KeyError):
        raise HTTPException(400, "Samtalen er udløbet. Start en ny samtale.") from None


class Question(BaseModel):
    question: str = Field(min_length=1, max_length=1000)
    session: str | None = Field(default=None, max_length=2048)


class Session(BaseModel):
    session: str = Field(min_length=1, max_length=2048)


@router.get("/status")
async def status(request: Request):
    await identity(request)
    return {"configured": configuration(request.scope.get("env")) is not None}


@router.post("/messages")
async def ask(body: Question, request: Request):
    subject = await identity(request)
    config = require_config(request.scope.get("env"))
    _, _, secret, space = config
    question = body.question.strip()
    if not question:
        raise HTTPException(400, "Skriv et spørgsmål først.")
    if body.session:
        conversation, _ = unseal(body.session, subject, space, secret)
        result = await api(config, "POST", f"/conversations/{conversation}/messages", {"content": question})
    else:
        result = await api(config, "POST", "/start-conversation", {"content": question, "enable_visualization": False})
    conversation = result.get("conversation_id")
    message = result.get("message_id") or result.get("id")
    if not all(isinstance(x, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", x) for x in (conversation, message)):
        raise HTTPException(502, "Databricks returnerede ikke en samtale.")
    return {"session": seal(subject, space, conversation, message, secret)}


@router.post("/messages/status")
async def message_status(body: Session, request: Request):
    subject = await identity(request)
    config = require_config(request.scope.get("env"))
    _, _, secret, space = config
    conversation, message = unseal(body.session, subject, space, secret)
    result = await api(config, "GET", f"/conversations/{conversation}/messages/{message}")
    state = result.get("status", "UNKNOWN")
    texts, rows, columns = [], [], []
    if state == "COMPLETED":
        for attachment in result.get("attachments") or []:
            if isinstance(attachment.get("text"), dict):
                content = attachment["text"].get("content")
                if isinstance(content, str):
                    texts.append(content[:12000])
            if attachment.get("query") and not rows:
                aid = attachment.get("attachment_id")
                if isinstance(aid, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", aid):
                    try:
                        qr = await api(config, "GET", f"/conversations/{conversation}/messages/{message}/attachments/{aid}/query-result")
                        statement = qr.get("statement_response") or {}
                        cols = ((statement.get("manifest") or {}).get("schema") or {}).get("columns") or []
                        columns = [str(c.get("name", ""))[:100] for c in cols[:12]]
                        rows = ((statement.get("result") or {}).get("data_array") or [])[:25]
                    except HTTPException:
                        raise HTTPException(502, "Genies tabelresultat kunne ikke hentes. Prøv igen.") from None
    return {"status": state, "text": "\n\n".join(texts), "columns": columns, "rows": rows}
