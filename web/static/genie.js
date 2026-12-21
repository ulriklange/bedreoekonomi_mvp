(() => {
  const panel = document.getElementById("genie-panel");
  if (!panel) return;
  const status = document.getElementById("genie-status");
  const form = document.getElementById("genie-form");
  const input = document.getElementById("genie-question");
  const send = document.getElementById("genie-send");
  const reset = document.getElementById("genie-reset");
  const log = document.getElementById("genie-log");
  const examples = document.getElementById("genie-examples");
  let session = null, ready = false, busy = false, checked = false;

  async function api(path, body) {
    const response = await fetch("/ai/genie/" + path, body === undefined ? {} : {
      method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)
    });
    let data;
    try { data = await response.json(); } catch { data = {}; }
    if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "AI kunne ikke kontaktes. Log eventuelt ind igen.");
    return data;
  }
  function controls() {
    send.disabled = !ready || busy;
    input.disabled = !ready || busy;
    reset.disabled = busy;
    examples.querySelectorAll("button").forEach(b => b.disabled = !ready || busy);
  }
  async function check() {
    if (checked) return;
    checked = true;
    status.textContent = "Kontrollerer AI-forbindelsen…";
    controls();
    try {
      const result = await api("status");
      ready = result.configured;
      status.textContent = ready ? "" : "Genie er endnu ikke sat op. Se vejledningen i projektets README.";
      if (!ready) checked = false;
    } catch (error) {
      status.textContent = error.message;
      checked = false;
    }
    controls();
  }
  panel.addEventListener("toggle", () => { if (panel.open) check(); });
  function addMessage(label, content, kind) {
    const box = document.createElement("div");
    box.className = "genie-message " + kind;
    const heading = document.createElement("strong");
    heading.textContent = label;
    const text = document.createElement("p");
    text.textContent = content;
    box.append(heading, text);
    log.append(box);
    return box;
  }
  function addRows(box, columns, rows) {
    if (!columns.length || !rows.length) return;
    const wrap = document.createElement("div");
    wrap.className = "genie-table-wrap";
    const table = document.createElement("table");
    const header = table.createTHead().insertRow();
    columns.forEach(c => { const th = document.createElement("th"); th.textContent = c; header.append(th); });
    const body = table.createTBody();
    rows.forEach(row => {
      const tr = body.insertRow();
      if (Array.isArray(row)) row.slice(0, columns.length).forEach(v => { tr.insertCell().textContent = v == null ? "—" : String(v); });
    });
    wrap.append(table);
    box.append(wrap);
  }
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question || !ready || busy) return;
    busy = true; controls(); input.value = "";
    addMessage("Dig", question, "genie-user");
    status.textContent = "Genie undersøger dine data…";
    try {
      const result = await api("messages", {question, session});
      session = result.session;
      let complete = false;
      for (let i = 0; i < 60; i++) {
        await sleep(2000);
        const answer = await api("messages/status", {session});
        if (answer.status === "COMPLETED") {
          const box = addMessage("Genie", answer.text || (answer.rows.length ? "Her er resultatet." : "Genie returnerede intet svar."), "genie-answer");
          addRows(box, answer.columns || [], answer.rows || []);
          complete = true; break;
        }
        if (["FAILED", "CANCELLED", "QUERY_RESULT_EXPIRED"].includes(answer.status)) throw new Error("Genie kunne ikke besvare spørgsmålet. Prøv at omformulere det.");
      }
      if (!complete) throw new Error("Genie svarede ikke i tide. Prøv igen senere.");
      status.textContent = "";
    } catch (error) {
      status.textContent = error.message;
    } finally { busy = false; controls(); }
  });
  reset.addEventListener("click", () => {
    session = null; log.replaceChildren(); status.textContent = ready ? "" : status.textContent;
  });
  examples.querySelectorAll("button").forEach(button => button.addEventListener("click", () => {
    input.value = button.dataset.question; input.focus();
  }));
  controls();
})();
