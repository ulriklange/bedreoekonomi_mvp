
const ruleForm = document.querySelector("#rule-form");
const rulePattern = document.querySelector("#rule-pattern");
const ruleCategory = document.querySelector("#rule-category");
const ruleFixedExpense = document.querySelector("#rule-fixed-expense");
const ruleFrequency = document.querySelector("#rule-frequency");
const ruleFrequencyLabel = document.querySelector("#rule-frequency-label");
const ruleAmount = document.querySelector("#rule-amount");
const ruleAmountLabel = document.querySelector("#rule-amount-label");
const ruleList = document.querySelector("#rule-list");
const ruleStatus = document.querySelector("#rule-status");
const ruleProgress = document.querySelector("#rule-progress");
const ruleApply = document.querySelector("#rule-apply");
const ruleSearch = document.querySelector("#rule-search");
const ruleCount = document.querySelector("#rule-count");

let savedRules = [];
let editingRuleId = null;

function ruleRequest(url, options = {}) {
  return requestJson(url, options);
}

function updateRuleFormVisibility() {
  const isFixed = ruleFixedExpense.checked;
  ruleFrequencyLabel.hidden = !isFixed;
  ruleAmountLabel.hidden = !isFixed;
  ruleFrequency.required = isFixed;
}

function resetRuleForm() {
  ruleForm.reset();
  editingRuleId = null;
  ruleCategory.value = "";
  ruleForm.querySelector('button[type="submit"]').textContent = "Gem regel";
  updateRuleFormVisibility();
  ruleForm.hidden = true;
}

function openRuleForm(rule = null) {
  document.querySelector("#rules-panel").open = true;
  ruleForm.hidden = false;
  editingRuleId = rule?.id ?? null;

  rulePattern.value = rule?.pattern ?? "";
  ruleCategory.value = rule?.category ?? "";
  ruleFixedExpense.checked = Boolean(rule?.is_fixed_expense);
  ruleFrequency.value = rule?.frequency ?? "monthly";
  ruleAmount.value = rule?.expected_amount ?? "";

  ruleForm.querySelector('button[type="submit"]').textContent =
    rule ? "Gem ændringer" : "Gem regel";

  updateRuleFormVisibility();
  rulePattern.focus();
}

function renderRules() {
  const query = ruleSearch.value.trim().toLocaleLowerCase("da-DK");

  const visible = savedRules.filter(rule =>
    `${rule.pattern} ${rule.category ?? ""} ${rule.frequency ?? ""}`
      .toLocaleLowerCase("da-DK")
      .includes(query)
  );

  ruleCount.textContent =
    `${savedRules.length} aktive ${savedRules.length === 1 ? "regel" : "regler"}`;

  ruleList.replaceChildren();

  if (!visible.length) {
    const empty = document.createElement("p");
    empty.className = "rule-empty";
    empty.textContent = savedRules.length
      ? "Ingen regler matcher søgningen."
      : "Der er ingen regler endnu.";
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

    const description = document.createElement("span");
    description.className = "rule-category-text";

    const functions = [];
    if (rule.category) functions.push(rule.category);
    if (rule.is_fixed_expense) functions.push("Fast udgift");

    description.textContent = functions.join(" · ");

    const caret = document.createElement("span");
    caret.className = "rule-caret";
    caret.setAttribute("aria-hidden", "true");

    summary.append(pattern, description, caret);

    const expanded = document.createElement("div");
    expanded.className = "rule-item-expanded";
    expanded.style.flexWrap = "wrap";

    const details = document.createElement("p");

    const detailParts = [];
    if (rule.category) {
      detailParts.push(`Kategori: ${rule.category}`);
    }
    if (rule.is_fixed_expense) {
      const frequencies = {
        monthly: "månedligt",
        quarterly: "kvartalsvist",
        semiannual: "halvårligt",
        annual: "årligt"
      };

      detailParts.push(
        `Fast udgift: ${frequencies[rule.frequency] ?? rule.frequency}`
      );

      detailParts.push(
        rule.expected_amount != null
          ? `Forventet beløb: ${formatAmount(rule.expected_amount)}`
          : "Beløb beregnes ud fra historikken"
      );
    }

    details.textContent = detailParts.join(" · ");

    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "secondary-button";
    edit.textContent = "Rediger";

    edit.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      openRuleForm(rule);
    });

  let removeFixed = null;

  if (rule.is_fixed_expense) {
    removeFixed = document.createElement("button");
    removeFixed.type = "button";
    removeFixed.className = "secondary-button";
    removeFixed.textContent = "Fjern som fast udgift";

    removeFixed.addEventListener("click", async event => {
    event.preventDefault();
    event.stopPropagation();

    if (!confirm(`Fjern “${rule.pattern}” som fast udgift?${rule.category ? " Kategoriseringen bevares." : ""}`)) return;

    removeFixed.disabled = true;
    ruleProgress.hidden = false;
    ruleStatus.textContent = "Opdaterer reglen…";

    try {
      if (rule.category) {
        await ruleRequest(`/transaction-rules/${rule.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            pattern: rule.pattern,
            category: rule.category,
            is_fixed_expense: false,
            frequency: null,
            expected_amount: null
          })
        });
      } else {
        await ruleRequest(`/transaction-rules/${rule.id}`, {
          method: "DELETE"
        });
      }

      await showRules();
      await loadUpcomingBills();
      ruleStatus.textContent = "Fast udgift fjernet fra prognosen.";
    } catch (error) {
      ruleStatus.textContent = error.message;
      removeFixed.disabled = false;
    } finally {
      ruleProgress.hidden = true;
    }
  });
}    
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "danger-button";
    remove.textContent = "Fjern regel";

    remove.addEventListener("click", async event => {
      event.preventDefault();
      event.stopPropagation();

      if (!confirm(`Fjern reglen for “${rule.pattern}”?`)) return;

      remove.disabled = true;
      ruleProgress.hidden = false;
      ruleStatus.textContent = "Fjerner reglen fra Lakebase…";

      try {
        await ruleRequest(`/transaction-rules/${rule.id}`, {
          method: "DELETE"
        });

        await showRules();
        ruleStatus.textContent = "Regel fjernet.";
        if (typeof loadUpcomingBills === "function") {
          await loadUpcomingBills();
        }
      } catch (error) {
        ruleStatus.textContent = error.message;
        remove.disabled = false;
      } finally {
        ruleProgress.hidden = true;
      }
    });

expanded.append(details, edit);

if (removeFixed) {
  expanded.append(removeFixed);
}

expanded.append(remove);
    item.append(summary, expanded);
    ruleList.append(item);
  }
}

async function showRules() {
  savedRules = await ruleRequest("/transaction-rules");
  renderRules();
}

async function initRules() {
  try {
    const categories = await ruleRequest("/categories");

    ruleCategory.replaceChildren(
      new Option("Ingen automatisk kategorisering", "")
    );

    for (const category of sortCategories(categories)) {
      if (!category.startsWith("Ingen kategori")) {
        ruleCategory.add(new Option(category, category));
      }
    }

    await showRules();
  } catch (error) {
    ruleStatus.textContent = error.message;
  }
}

document.querySelector("#rule-new").addEventListener("click", event => {
  event.preventDefault();
  event.stopPropagation();
  openRuleForm();
});

document.querySelector("#rule-cancel").addEventListener("click", resetRuleForm);

ruleFixedExpense.addEventListener("change", updateRuleFormVisibility);
ruleSearch.addEventListener("input", renderRules);

ruleForm.addEventListener("submit", async event => {
  event.preventDefault();

  const submitButton = ruleForm.querySelector('button[type="submit"]');
  const isFixed = ruleFixedExpense.checked;
  const category = ruleCategory.value || null;
  const expectedAmount = ruleAmount.value.trim();

  if (!category && !isFixed) {
    ruleStatus.textContent =
      "Vælg en kategori eller markér reglen som fast udgift.";
    return;
  }

  if (isFixed && !ruleFrequency.value) {
    ruleStatus.textContent = "Vælg hyppighed for den faste udgift.";
    return;
  }

  const wasEditing = editingRuleId !== null;

  const payload = {
    pattern: rulePattern.value.trim(),
    category,
    is_fixed_expense: isFixed,
    frequency: isFixed ? ruleFrequency.value : null,
    expected_amount: isFixed && expectedAmount
      ? Number(expectedAmount)
      : null
  };

  submitButton.disabled = true;
  ruleProgress.hidden = false;
  ruleStatus.textContent = "Gemmer regel i Lakebase…";

  try {
    const url = wasEditing
      ? `/transaction-rules/${editingRuleId}`
      : "/transaction-rules";

    await ruleRequest(url, {
      method: wasEditing ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    resetRuleForm();
    ruleApply.hidden = true;
    await showRules();

    if (typeof loadUpcomingBills === "function") {
      await loadUpcomingBills();
    }

      ruleStatus.textContent = wasEditing
      ? "Regel opdateret."
      : "Regel gemt.";
  } catch (error) {
    ruleStatus.textContent = error.message;
  } finally {
    submitButton.disabled = false;
    ruleProgress.hidden = true;
  }
});

document.querySelector("#rule-preview").addEventListener("click", async () => {
  try {
    const result = await ruleRequest("/category-rules/apply", {
      method: "POST"
    });

    ruleStatus.textContent =
      `${result.matched} ukategoriserede posteringer matcher kategorireglerne.`;

    ruleApply.hidden = result.matched === 0;
  } catch (error) {
    ruleStatus.textContent = error.message;
    ruleApply.hidden = true;
  }
});

ruleApply.addEventListener("click", async () => {
  if (!confirm(
    "Gem kategorier for alle matchende ukategoriserede posteringer?"
  )) return;

  ruleApply.disabled = true;
  ruleProgress.hidden = false;
  ruleStatus.textContent = "Gemmer kategorier i Lakebase…";

  try {
    const result = await ruleRequest(
      "/category-rules/apply?confirm=true",
      { method: "POST" }
    );

    ruleApply.hidden = true;

    if (typeof loadReview === "function") await loadReview();
    if (typeof loadMonth === "function") await loadMonth();
    if (typeof loadUpcomingBills === "function") {
      await loadUpcomingBills();
    }

    ruleStatus.textContent =
      `${result.matched} posteringer opdateret. Overblikket er opdateret.`;
  } catch (error) {
    ruleStatus.textContent = error.message;
  } finally {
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
