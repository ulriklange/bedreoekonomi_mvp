const ruleForm = document.querySelector("#rule-form");
const rulePattern = document.querySelector("#rule-pattern");
const fixedExpenseRuleForm = document.querySelector("#fixed-expense-rule-form");
const fixedExpenseRulePattern = document.querySelector("#fixed-expense-rule-pattern");
const fixedExpenseRuleList = document.querySelector("#fixed-expense-rule-list");
const fixedExpenseRuleStatus = document.querySelector("#fixed-expense-rule-status");
const fixedExpenseRuleProgress = document.querySelector("#fixed-expense-rule-progress");
const fixedExpenseRuleSearch = document.querySelector("#fixed-expense-rule-search");
const fixedExpenseRuleCount = document.querySelector("#fixed-expense-rule-count");
let savedFixedExpenseRules = [];
const ruleCategory = document.querySelector("#rule-category");
const ruleList = document.querySelector("#rule-list");
const ruleStatus = document.querySelector("#rule-status");
const ruleProgress = document.querySelector("#rule-progress");
const ruleApply = document.querySelector("#rule-apply");
const ruleSearch = document.querySelector("#rule-search");
const ruleCount = document.querySelector("#rule-count");
let savedRules = [];

function ruleRequest(url, options = {}) {
  return requestJson(url, options);
}

function renderRules() {
  const query = ruleSearch.value.trim().toLocaleLowerCase("da-DK");
  const visible = savedRules.filter((rule) =>
    `${rule.pattern} ${rule.category}`.toLocaleLowerCase("da-DK").includes(query));
  ruleCount.textContent = `${savedRules.length} aktive ${savedRules.length === 1 ? "regel" : "regler"}`;
  ruleList.replaceChildren();
  if (!visible.length) {
    const empty = document.createElement("p");
    empty.className = "rule-empty";
    empty.textContent = savedRules.length ? "Ingen regler matcher søgningen." : "Der er ingen regler endnu.";
    ruleList.append(empty);
    return;
  }
  for (const rule of visible) {
    const item = document.createElement("details");
    item.className = "rule-item";
    const summary = document.createElement("summary");
    summary.className = "rule-item-summary";
    const pattern = document.createElement("span");
    pattern.className = "rule-pattern-text";
    pattern.textContent = rule.pattern;
    pattern.title = rule.pattern;
    const category = document.createElement("span");
    category.className = "rule-category-text";
    category.textContent = `→ ${rule.category}`;
    const caret = document.createElement("span");
    caret.className = "rule-caret";
    caret.setAttribute("aria-hidden", "true");
    summary.append(pattern, category, caret);
    const expanded = document.createElement("div");
    expanded.className = "rule-item-expanded";
    const description = document.createElement("p");
    description.textContent = `Posteringer med “${rule.pattern}” i modtagernavnet får kategorien “${rule.category}”.`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "danger-button";
    remove.textContent = "Fjern regel";
    remove.addEventListener("click", async () => {
      if (!confirm(`Fjern reglen for “${rule.pattern}”?`)) return;
      remove.disabled = true;
      ruleProgress.hidden = false;
      ruleStatus.textContent = "Fjerner reglen fra Lakebase…";
      try {
        await ruleRequest(`/category-rules/${rule.id}`, { method: "DELETE" });
        ruleApply.hidden = true;
        await showRules();
        ruleStatus.textContent = "Regel fjernet fra Lakebase.";
      } catch (error) {
        ruleStatus.textContent = error.message;
        remove.disabled = false;
      } finally {
        ruleProgress.hidden = true;
      }
    });
    const rename = document.createElement("button");
rename.type = "button";
rename.className = "secondary-button";
rename.textContent = "Omdøb";

rename.addEventListener("click", async () => {
  const newPattern = prompt("Nyt navn på kategoriseringen:", rule.pattern);

  if (newPattern === null || newPattern.trim() === "") return;

  rename.disabled = true;
  ruleProgress.hidden = false;
  ruleStatus.textContent = "Opdaterer kategoriseringen i Lakebase…";

  try {
    await ruleRequest(`/category-rules/${rule.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pattern: newPattern.trim(),
        category: rule.category
      })
    });

    await showRules();
    ruleStatus.textContent = "Kategoriseringen er omdøbt.";
  } catch (error) {
    ruleStatus.textContent = error.message;
    rename.disabled = false;
  } finally {
    ruleProgress.hidden = true;
  }
});
    expanded.append(description, rename, remove);
    item.append(summary, expanded);
    ruleList.append(item);
  }
}

async function showRules() {
  savedRules = await ruleRequest("/category-rules");
  renderRules();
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

document.querySelector("#rule-new").addEventListener("click", (event) => {
  event.preventDefault();
  event.stopPropagation();
  document.querySelector("#rules-panel").open = true;
  ruleForm.hidden = false;
  rulePattern.focus();
});
document.querySelector("#rule-cancel").addEventListener("click", () => {
  ruleForm.reset();
  ruleForm.hidden = true;
});
ruleSearch.addEventListener("input", renderRules);

ruleForm.addEventListener("submit", async event => {
  event.preventDefault();
  const submitButton = ruleForm.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  ruleProgress.hidden = false;
  ruleStatus.textContent = "Gemmer reglen i Lakebase…";
  try {
    await ruleRequest("/category-rules", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pattern: rulePattern.value, category: ruleCategory.value }) });
    ruleForm.reset();
    ruleForm.hidden = true;
    ruleApply.hidden = true;
    await showRules();
    ruleStatus.textContent = "Regel gemt i Lakebase.";
  } catch (error) { ruleStatus.textContent = error.message; }
  finally {
    submitButton.disabled = false;
    ruleProgress.hidden = true;
  }
});

document.querySelector("#rule-preview").addEventListener("click", async () => {
  try {
    const result = await ruleRequest("/category-rules/apply", { method: "POST" });
    ruleStatus.textContent = result.matched + " ukategoriserede posteringer matcher reglerne.";
    ruleApply.hidden = result.matched === 0;
  } catch (error) { ruleStatus.textContent = error.message; ruleApply.hidden = true; }
});
ruleApply.addEventListener("click", async () => {
  if (!confirm("Gem kategorier for alle matchende ukategoriserede posteringer?")) return;
  ruleApply.disabled = true;
  ruleProgress.hidden = false;
  ruleStatus.textContent = "Gemmer kategorier i Lakebase…";
  try {
    const result = await ruleRequest("/category-rules/apply?confirm=true", { method: "POST" });
    ruleApply.hidden = true;
    if (typeof loadReview === "function") await loadReview();
    if (typeof loadMonth === "function") await loadMonth();
    if (typeof loadUpcomingBills === "function") await loadUpcomingBills();
    ruleStatus.textContent = result.matched + " posteringer opdateret i Lakebase. Overblikket er opdateret.";
  } catch (error) { ruleStatus.textContent = error.message; }
  finally {
    ruleApply.disabled = false;
    ruleProgress.hidden = true;
  }
});
document.querySelector("#rules-panel").addEventListener("toggle", function () {
  if (this.open && !this.dataset.initialized) {
    this.dataset.initialized = "true";
    initRules();
  }
});
document.querySelector("#rules-panel").dataset.initialized = "true";
initRules();


function renderFixedExpenseRules() {
  const query = fixedExpenseRuleSearch.value.trim().toLocaleLowerCase("da-DK");
  const visible = savedFixedExpenseRules.filter(rule =>
    rule.pattern.toLocaleLowerCase("da-DK").includes(query)
  );

  fixedExpenseRuleCount.textContent =
    `${savedFixedExpenseRules.length} aktive ${savedFixedExpenseRules.length === 1 ? "regel" : "regler"}`;

  fixedExpenseRuleList.replaceChildren();

  if (!visible.length) {
    const empty = document.createElement("p");
    empty.className = "rule-empty";
    empty.textContent = savedFixedExpenseRules.length
      ? "Ingen regler matcher søgningen."
      : "Der er ingen faste udgiftsregler endnu.";
    fixedExpenseRuleList.append(empty);
    return;
  }

  for (const rule of visible) {
    const item = document.createElement("details");
    item.className = "rule-item";

    const summary = document.createElement("summary");
    summary.className = "rule-item-summary";

    const pattern = document.createElement("span");
    pattern.className = "rule-pattern-text";
    pattern.textContent = rule.pattern;

    const caret = document.createElement("span");
    caret.className = "rule-caret";
    caret.setAttribute("aria-hidden", "true");

    summary.append(pattern, caret);

    const expanded = document.createElement("div");
    expanded.className = "rule-item-expanded";

    const description = document.createElement("p");
    description.textContent =
      `Betalinger med “${rule.pattern}” i modtagernavnet behandles som faste udgifter.`;

    const rename = document.createElement("button");
    rename.type = "button";
    rename.className = "secondary-button";
    rename.textContent = "Omdøb";

    rename.addEventListener("click", async () => {
      const newPattern = prompt("Nyt tekstfilter:", rule.pattern);
      if (newPattern === null || !newPattern.trim()) return;

      rename.disabled = true;
      fixedExpenseRuleProgress.hidden = false;
      fixedExpenseRuleStatus.textContent = "Opdaterer tekstfilter…";

      try {
        await ruleRequest(`/fixed-expense-rules/${rule.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pattern: newPattern.trim() })
        });

        await showFixedExpenseRules();
        fixedExpenseRuleStatus.textContent = "Tekstfilter omdøbt.";
      } catch (error) {
        fixedExpenseRuleStatus.textContent = error.message;
        rename.disabled = false;
      } finally {
        fixedExpenseRuleProgress.hidden = true;
      }
    });

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "danger-button";
    remove.textContent = "Fjern regel";

    remove.addEventListener("click", async () => {
      if (!confirm(`Fjern tekstfilteret “${rule.pattern}”?`)) return;

      remove.disabled = true;
      fixedExpenseRuleProgress.hidden = false;
      fixedExpenseRuleStatus.textContent = "Fjerner tekstfilter…";

      try {
        await ruleRequest(`/fixed-expense-rules/${rule.id}`, {
          method: "DELETE"
        });

        await showFixedExpenseRules();
        fixedExpenseRuleStatus.textContent = "Tekstfilter fjernet.";
      } catch (error) {
        fixedExpenseRuleStatus.textContent = error.message;
        remove.disabled = false;
      } finally {
        fixedExpenseRuleProgress.hidden = true;
      }
    });

    expanded.append(description, rename, remove);
    item.append(summary, expanded);
    fixedExpenseRuleList.append(item);
  }
}

async function showFixedExpenseRules() {
  savedFixedExpenseRules = await ruleRequest("/fixed-expense-rules");
  renderFixedExpenseRules();

  if (typeof loadUpcomingBills === "function") {
    await loadUpcomingBills();
  }
}

async function initFixedExpenseRules() {
  try {
    await showFixedExpenseRules();
  } catch (error) {
    fixedExpenseRuleStatus.textContent = error.message;
  }
}

document.querySelector("#fixed-expense-rule-new").addEventListener("click", event => {
  event.preventDefault();
  event.stopPropagation();

  document.querySelector("#fixed-expense-rules-panel").open = true;
  fixedExpenseRuleForm.hidden = false;
  fixedExpenseRulePattern.focus();
});

document.querySelector("#fixed-expense-rule-cancel").addEventListener("click", () => {
  fixedExpenseRuleForm.reset();
  fixedExpenseRuleForm.hidden = true;
});

fixedExpenseRuleSearch.addEventListener("input", renderFixedExpenseRules);

fixedExpenseRuleForm.addEventListener("submit", async event => {
  event.preventDefault();

  const submitButton = fixedExpenseRuleForm.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  fixedExpenseRuleProgress.hidden = false;
  fixedExpenseRuleStatus.textContent = "Gemmer tekstfilter…";

  try {
    await ruleRequest("/fixed-expense-rules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pattern: fixedExpenseRulePattern.value.trim()
      })
    });

    fixedExpenseRuleForm.reset();
    fixedExpenseRuleForm.hidden = true;
    await showFixedExpenseRules();
    fixedExpenseRuleStatus.textContent = "Tekstfilter gemt.";
  } catch (error) {
    fixedExpenseRuleStatus.textContent = error.message;
  } finally {
    submitButton.disabled = false;
    fixedExpenseRuleProgress.hidden = true;
  }
});

document.querySelector("#fixed-expense-rules-panel").addEventListener("toggle", function () {
  if (this.open && !this.dataset.initialized) {
    this.dataset.initialized = "true";
    initFixedExpenseRules();
  }
});
