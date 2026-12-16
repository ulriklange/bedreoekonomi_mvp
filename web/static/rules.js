const ruleForm = document.querySelector("#rule-form");
const rulePattern = document.querySelector("#rule-pattern");
const ruleCategory = document.querySelector("#rule-category");
const ruleList = document.querySelector("#rule-list");
const ruleStatus = document.querySelector("#rule-status");
const ruleApply = document.querySelector("#rule-apply");

function ruleRequest(url, options = {}) {
  return requestJson(url, options);
}
async function showRules() {
  const rules = await ruleRequest("/category-rules");
  ruleList.replaceChildren();
  for (const rule of rules) {
    const row = document.createElement("div");
    row.className = "review-row";
    const label = document.createElement("span");
    label.textContent = rule.pattern + " → " + rule.category;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Fjern";
    remove.addEventListener("click", async () => {
      if (!confirm("Fjern denne regel?")) return;
      try {
        await ruleRequest("/category-rules/" + rule.id, {method: "DELETE"});
        ruleApply.hidden = true;
        await showRules();
        ruleStatus.textContent = "Regel fjernet.";
      } catch (error) { ruleStatus.textContent = error.message; }
    });
    row.append(label, remove);
    ruleList.append(row);
  }
}
async function initRules() {
  try {
    const categories = await ruleRequest("/categories");
    for (const category of sortCategories(categories)) {
      if (!category.startsWith("Ingen kategori")) ruleCategory.add(new Option(category, category));
    }
    await showRules();
  } catch (error) { ruleStatus.textContent = error.message; }
}
ruleForm.addEventListener("submit", async event => {
  event.preventDefault();
  try {
    await ruleRequest("/category-rules", {method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({pattern: rulePattern.value, category: ruleCategory.value})});
    rulePattern.value = "";
    ruleApply.hidden = true;
    await showRules();
    ruleStatus.textContent = "Regel gemt.";
  } catch (error) { ruleStatus.textContent = error.message; }
});
document.querySelector("#rule-preview").addEventListener("click", async () => {
  try {
    const result = await ruleRequest("/category-rules/apply", {method: "POST"});
    ruleStatus.textContent = result.matched + " ukategoriserede posteringer matcher reglerne.";
    ruleApply.hidden = result.matched === 0;
  } catch (error) { ruleStatus.textContent = error.message; ruleApply.hidden = true; }
});
ruleApply.addEventListener("click", async () => {
  if (!confirm("Gem kategorier for alle matchende ukategoriserede posteringer?")) return;
  ruleApply.disabled = true;
  try {
    const result = await ruleRequest("/category-rules/apply?confirm=true", {method: "POST"});
    ruleStatus.textContent = result.matched + " posteringer matchet. Kategorier gemt.";
    ruleApply.hidden = true;
    if (typeof loadReview === "function") await loadReview();
    if (typeof loadMonth === "function") loadMonth();
    if (typeof loadUpcomingBills === "function") loadUpcomingBills();
  } catch (error) { ruleStatus.textContent = error.message; }
  finally { ruleApply.disabled = false; }
});
document.querySelector("#rules-panel").addEventListener("toggle", function () {
  if (this.open && !this.dataset.initialized) {
    this.dataset.initialized = "true";
    initRules();
  }
});
