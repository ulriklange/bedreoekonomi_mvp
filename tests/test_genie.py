import unittest
from types import SimpleNamespace
from fastapi import HTTPException
from app.genie import configuration, seal, unseal, verify_access_token


class GenieTests(unittest.TestCase):
    def test_configuration(self):
        env = SimpleNamespace(DATABRICKS_HOST="https://adb-123.4.azuredatabricks.net",
            DATABRICKS_CLIENT_ID="id", DATABRICKS_CLIENT_SECRET="secret", DATABRICKS_GENIE_SPACE_ID="abc")
        self.assertIsNotNone(configuration(env))
        env.DATABRICKS_HOST = "https://evil.example"
        self.assertIsNone(configuration(env))

    def test_session_owner_and_signature(self):
        token = seal("user", "space", "conversation", "message", "secret")
        self.assertEqual(unseal(token, "user", "space", "secret"), ("conversation", "message"))
        for owner, secret in [("other", "secret"), ("user", "wrong")]:
            with self.assertRaises(HTTPException):
                unseal(token, owner, "space", secret)

    def test_invalid_access_token(self):
        with self.assertRaises(HTTPException):
            verify_access_token("bad.token.signature", [], "issuer", "audience")


if __name__ == "__main__":
    unittest.main()
