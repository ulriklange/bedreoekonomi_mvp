const monthPicker = document.querySelector("#month-picker");
const loadingMessage = document.querySelector("#loading-message");
const errorMessage = document.querySelector("#error-message");
const dashboardContent = document.querySelector("#dashboard-content");
const bankSyncButton = document.querySelector("#bank-sync-button");
const bankSyncStatus = document.querySelector("#bank-sync-status");
const categoryList = document.querySelector("#category-list");
const emptyCategories = document.querySelector("#empty-categories");
const billsList = document.querySelector("#bills-list");
const emptyBills = document.querySelector("#empty-bills");
let upcomingBills = [];
let upcomingBillsLoaded = false;
let currentSummary = null;
let currentCategoryData = [];
let currentIsForecast = false;
let categoryViewMode = "spending";
const transactionsDialog = document.querySelector("#transactions-dialog");
const transactionDialogTitle = document.querySelector("#transactions-dialog-title");
const transactionDialogPeriod = document.querySelector("#transactions-dialog-period");
const transactionDialogStatus = document.querySelector("#transactions-dialog-status");
const transactionDialogList = document.querySelector("#transactions-dialog-list");
const categoryDetailView = document.querySelector("#category-detail-view");
const detailTransactionList = document.querySelector("#detail-transactions");
let detailTransactions = [];
let detailSubcategories = [];
let activeDetailCategory = null;
let activeDetailForecast = false;
let activeDetailFilter = "";

// Python Workers use synchronous database operations. Keep requests from this
// dashboard sequential until the response body has been consumed.
let requestQueue = Promise.resolve();
function requestJson(url, options = {}) {
  const request = requestQueue.then(async () => {
    const response = await fetch(url, options);
    const text = await response.text();
    let body;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      throw new Error(response.ok
        ? "API'en returnerede et uventet svar. Kontrollér dit login."
        : `API'en svarede med status ${response.status}.`);
    }
    if (!response.ok) {
      throw new Error(typeof body?.detail === "string" ? body.detail : `API'en svarede med status ${response.status}`);
    }
    return body;
  });
  requestQueue = request.catch(() => {});
  return request;
}

const danishCurrency = new Intl.NumberFormat("da-DK", {
  style: "currency",
  currency: "DKK",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const formatAmount = (value) => danishCurrency.format(Number(value || 0));

const categoryCollator = new Intl.Collator("da-DK", { sensitivity: "base" });
const sortCategories = (categories) => [...categories].sort(categoryCollator.compare);

function formatMonth(year, month) {
  return new Intl.DateTimeFormat("da-DK", { month: "long", year: "numeric" })
    .format(new Date(year, month - 1, 1));
}

function formatDate(value) {
  return new Intl.DateTimeFormat("da-DK", { day: "numeric", month: "short" })
    .format(new Date(`${value}T12:00:00`));
}

function appendText(parent, tagName, className, text) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  element.textContent = text;
  parent.append(element);
  return element;
}

let comparisonMode = "month";
let comparisonData = null;
let comparisonRequest = 0;

function comparisonLabel(current, previous) {
  const change = Number(current) - Number(previous);
  if (!change) return "Uændret";
  const direction = change > 0 ? "Stigning" : "Fald";
  const percent = Number(previous) > 0
    ? ` · ${(Math.abs(change) / Number(previous) * 100).toLocaleString("da-DK", { maximumFractionDigits: 1 })} %`
    : "";
  return `${direction} ${formatAmount(Math.abs(change))}${percent}`;
}

async function loadComparison() {
  const request = ++comparisonRequest;
  const period = document.querySelector("#comparison-period");
  const toolbar = document.querySelector(".comparison-toolbar");
  toolbar.hidden = currentIsForecast || categoryViewMode === "scenario";
  comparisonData = null;
  if (toolbar.hidden || !monthPicker.value) { period.textContent = ""; return; }
  const [year, month] = monthPicker.value.split("-").map(Number);
  const today = new Date();
  const asOf = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,"0")}-${String(today.getDate()).padStart(2,"0")}`;
  period.textContent = "Henter sammenligning…";
  try {
    const data = await requestJson(`/transactions/comparison?year=${year}&month=${month}&as_of=${asOf}&comparison=${comparisonMode}`);
    if (request !== comparisonRequest) return;
    comparisonData = data;
    period.textContent = `${formatDate(data.start)} – ${formatDate(data.end)} sammenlignet med ${formatDate(data.previous_start)} – ${formatDate(data.previous_end)} (${data.previous_start.slice(0,4)}).`;
    renderCategories(currentCategoryData, currentIsForecast);
  } catch (error) {
    if (request === comparisonRequest) period.textContent = `Kunne ikke hente sammenligning. ${error.message}`;
  }
}

function renderCategories(categories, isForecast = false) {
  currentCategoryData = categories;
  currentIsForecast = isForecast;
  categoryList.replaceChildren();
  const categoryEmpty = document.querySelector("#empty-categories");
  const scenarioPanel = document.querySelector("#scenario-panel");
  scenarioPanel.hidden = categoryViewMode !== "scenario";
  document.querySelector("#categories-heading").textContent =
    categoryViewMode === "scenario" ? "Prognose pr. kategori" : "Forbrug pr. kategori";
  if (categoryViewMode === "scenario") {
    categoryEmpty.hidden = true;
    renderScenario();
    return;
  }

  const visibleCategories = [...categories]
    .filter((category) => Number(category.expense_total) > 0)
    .sort((a, b) => Number(b.expense_total) - Number(a.expense_total));
  const totalExpenses = Number(currentSummary?.expense_total ?? categories.reduce((sum, item) => sum + Number(item.expense_total || 0), 0));

  categoryEmpty.hidden = visibleCategories.length > 0;
  for (const category of visibleCategories) {
    const group = document.createElement("button");
    group.type = "button";
    group.className = "category-group";
    group.setAttribute("aria-label", `Vis ${category.main_category}, ${category.transaction_count} posteringer`);
    const details = document.createElement("span");
    details.className = "category-summary-details";
    appendText(details, "span", "category-name", category.main_category);
    appendText(details, "span", "category-meta",
      `${category.transaction_count} ${category.transaction_count === 1 ? "postering" : "posteringer"}`);
    group.append(details);
    appendText(group, "span", "category-amount", formatAmount(category.expense_total));

    const share = totalExpenses > 0 ? Math.min(100, Number(category.expense_total) / totalExpenses * 100) : 0;
    appendText(details, "span", "category-share", `${share.toLocaleString("da-DK", { maximumFractionDigits: 1 })} % af samlede udgifter`);
    const comparison = comparisonData?.categories?.[category.main_category];
    if (comparison && !isForecast) {
      const change = Number(comparison.current) - Number(comparison.previous);
      appendText(details, "span", `category-comparison ${change > 0 ? "negative" : change < 0 ? "positive" : ""}`,
        `${comparisonLabel(comparison.current, comparison.previous)} · før ${formatAmount(comparison.previous)}`);
      const sub = comparison.subcategories?.["Dagligvarer"];
      if (sub && category.main_category === "Mad og indkøb") {
        appendText(details, "span", "category-comparison", `Dagligvarer: ${comparisonLabel(sub.current, sub.previous)}`);
      }
    }
    const track = document.createElement("span");
    track.className = "bar-track";
    track.setAttribute("aria-hidden", "true");
    const fill = document.createElement("span");
    fill.className = "bar-fill";
    fill.style.width = `${share}%`;
    track.append(fill);
    group.append(track);
    group.addEventListener("click", () => openCategoryPage(category, isForecast, true));
    categoryList.append(group);
  }
}

let editableCategoriesPromise;
function getEditableCategories() {
  if (!editableCategoriesPromise) {
    editableCategoriesPromise = requestJson("/categories")
      .then(categories => sortCategories(categories).filter(category => !category.startsWith("Ingen kategori")))
      .catch(error => { editableCategoriesPromise = null; throw error; });
  }
  return editableCategoriesPromise;
}

function addTransactionCategoryEditor(row, transaction, onSaved) {
  const editor = document.createElement("details");
  editor.className = "transaction-category-editor";
  const toggle = document.createElement("summary");
  toggle.textContent = "Skift kategori";
  editor.append(toggle);
  const controls = document.createElement("div");
  controls.className = "transaction-category-controls";
  const select = document.createElement("select");
  select.setAttribute("aria-label", `Kategori for ${transaction.merchant}`);
  const save = document.createElement("button");
  save.type = "button";
  save.textContent = "Gem";
  save.disabled = true;
  const status = document.createElement("span");
  status.className = "transaction-category-status";
  status.setAttribute("role", "status");
  controls.append(select, save, status);
  editor.append(controls);
  row.append(editor);
  let ready = false;
  editor.addEventListener("toggle", async () => {
    if (!editor.open || ready) return;
    status.textContent = "Henter kategorier…";
    try {
      const categories = await getEditableCategories();
      select.replaceChildren();
      if (!categories.includes(transaction.category)) {
        select.add(new Option(transaction.category || "Vælg kategori", transaction.category || ""));
      }
      for (const category of categories) select.add(new Option(category, category));
      select.value = transaction.category || "";
      ready = true;
      status.textContent = "";
    } catch (error) {
      status.textContent = `Kunne ikke hente kategorier. ${error.message}`;
    }
  });
  select.addEventListener("change", () => {
    save.disabled = !select.value || select.value === transaction.category;
    status.textContent = "";
  });
  save.addEventListener("click", async () => {
    if (!select.value || select.value === transaction.category) return;
    save.disabled = true;
    select.disabled = true;
    status.textContent = "Gemmer…";
    try {
      const updated = await requestJson(`/transactions/${transaction.id}/category?category=${encodeURIComponent(select.value)}`, { method: "PATCH" });
      Object.assign(transaction, updated);
      toggle.textContent = "Kategori gemt · Skift kategori";
      status.textContent = "Gemt i Lakebase.";
      onSaved(transaction);
      await loadMonth({ background: true });
      await Promise.all([loadFoodBudget(), loadUpcomingBills()]);
      if (transactionsDialog.open && transactionDialogTitle.textContent.startsWith("Rådighedsbeløb")) {
        void renderAvailableTransactions();
      }
      if (!categoryDetailView.hidden && activeDetailCategory) {
        const refreshed = currentCategoryData.find(item => item.main_category === activeDetailCategory.main_category);
        if (refreshed) {
          activeDetailCategory = refreshed;
          renderCategoryHeading(refreshed, activeDetailFilter);
        } else {
          activeDetailCategory = { main_category: activeDetailCategory.main_category, transaction_count: 0, expense_total: 0, income_total: 0, subcategories: [] };
          renderCategoryHeading(activeDetailCategory, activeDetailFilter);
        }
        renderDetailTransactions();
        document.querySelector("#detail-transactions-status").textContent = "Kategorien er gemt i Lakebase.";
      }
    } catch (error) {
      status.textContent = `Kunne ikke gemme kategorien. ${error.message}`;
      save.disabled = false;
    } finally {
      select.disabled = false;
    }
  });
}

function renderDetailTransactions() {
  detailTransactionList.replaceChildren();
  const rows = activeDetailFilter
    ? detailTransactions.filter((row) => row.category === activeDetailFilter)
    : detailTransactions;
  document.querySelector("#detail-transaction-count").textContent = `${rows.length} ${rows.length === 1 ? "postering" : "posteringer"}`;
  for (const transaction of rows) {
    const row = document.createElement("article");
    row.className = "transaction-row";
    const details = document.createElement("div");
    details.className = "transaction-details";
    appendText(details, "span", "transaction-merchant", transaction.merchant);
    appendText(details, "span", "transaction-meta", `${formatDate(transaction.date)} · ${transaction.category}`);
    row.append(details);
    appendText(row, "span", `transaction-amount ${Number(transaction.amount) > 0 ? "positive" : "negative"}`, formatAmount(transaction.amount));
    addTransactionCategoryEditor(row, transaction, updated => {
      detailTransactions = detailTransactions.filter(item => item.id !== updated.id || updated.main_category === activeDetailCategory?.main_category);
      renderDetailTransactions();
    });
    detailTransactionList.append(row);
  }
  document.querySelector("#detail-transactions-status").textContent = rows.length
    ? ""
    : (activeDetailFilter ? "Ingen posteringer i denne underkategori." : "Ingen posteringer i perioden.");
}

function setDetailFilter(category) {
  activeDetailFilter = category;
  for (const button of document.querySelectorAll("#detail-category-filters button")) {
    button.setAttribute("aria-pressed", String(button.dataset.category === category));
  }
  renderDetailTransactions();
}

function renderCategoryHeading(category, selectedFilter = "") {
  document.querySelector("#detail-period").textContent = formatMonth(...monthPicker.value.split("-").map(Number));
  document.querySelector("#category-detail-title").textContent = category.main_category;
  document.querySelector("#detail-count").textContent = `${category.transaction_count} ${category.transaction_count === 1 ? "postering" : "posteringer"} i perioden`;
  document.querySelector("#detail-total").textContent = formatAmount(category.expense_total);
  const income = Number(category.income_total || 0);
  const incomeElement = document.querySelector("#detail-income");
  incomeElement.hidden = income <= 0;
  incomeElement.textContent = income > 0 ? `Indtægter i kategorien  +${formatAmount(income)}` : "";
  detailSubcategories = [...(category.subcategories || [])]
    .filter((item) => Number(item.expense_total) > 0 || Number(item.income_total) > 0)
    .sort((a, b) => Number(b.expense_total) - Number(a.expense_total));
  const comparison = comparisonData?.categories?.[category.main_category];
  const comparisonElement = document.querySelector("#detail-comparison");
  comparisonElement.hidden = !comparison || activeDetailForecast;
  comparisonElement.replaceChildren();
  if (comparison && !activeDetailForecast) {
    appendText(comparisonElement, "p", "", `${comparisonLabel(comparison.current, comparison.previous)} · før ${formatAmount(comparison.previous)}`);
    for (const [name, values] of Object.entries(comparison.subcategories || {})) {
      appendText(comparisonElement, "p", "", `${name} · ${comparisonLabel(values.current, values.previous)}`);
    }
  }
  const bar = document.querySelector("#detail-distribution-bar");
  const legend = document.querySelector("#detail-subcategory-list");
  bar.replaceChildren(); legend.replaceChildren();
  const expenseTotal = Math.max(0, Number(category.expense_total || 0));
  const colors = ["#4c9a73", "#e2ae53", "#6e91ba", "#9c7abd", "#d17d68"];
  detailSubcategories.forEach((item, index) => {
    const value = Number(item.expense_total || 0);
    if (value > 0) {
      const segment = document.createElement("span");
      segment.style.width = `${(value / expenseTotal) * 100}%`;
      segment.style.backgroundColor = colors[index % colors.length];
      bar.append(segment);
    }
    const row = document.createElement("button");
    row.type = "button";
    row.className = "detail-subcategory";
    row.dataset.category = item.category;
    row.setAttribute("aria-pressed", "false");
    row.addEventListener("click", () => setDetailFilter(item.category));
    const label = document.createElement("span"); label.className = "detail-subcategory-label";
    const dot = document.createElement("i"); dot.style.backgroundColor = colors[index % colors.length]; dot.setAttribute("aria-hidden", "true");
    label.append(dot, document.createTextNode(item.category)); row.append(label);
    const values = document.createElement("span"); values.className = "detail-subcategory-values";
    appendText(values, "strong", "", formatAmount(value > 0 ? value : item.income_total));
    appendText(values, "small", "", `${expenseTotal > 0 ? ((value / expenseTotal) * 100).toLocaleString("da-DK", { maximumFractionDigits: 1 }) : "0"} %`);
    row.append(values); legend.append(row);
  });
  const filters = document.querySelector("#detail-category-filters");
  filters.replaceChildren();
  const options = ["", ...detailSubcategories.map((item) => item.category)];
  activeDetailFilter = options.includes(selectedFilter) ? selectedFilter : "";
  selectedFilter = activeDetailFilter;
  options.forEach((categoryName, index) => {
    const button = document.createElement("button");
    button.type = "button"; button.dataset.category = categoryName;
    button.textContent = index === 0 ? "Alle" : categoryName;
    button.setAttribute("aria-pressed", String(categoryName === selectedFilter));
    button.addEventListener("click", () => setDetailFilter(categoryName));
    filters.append(button);
  });
}

async function openCategoryPage(category, isForecast = false, pushHistory = false) {
  activeDetailCategory = category;
  activeDetailForecast = isForecast;
  activeDetailFilter = "";
  if (pushHistory) history.pushState({ category: category.main_category }, "", `#kategori/${encodeURIComponent(category.main_category)}`);
  dashboardContent.hidden = true;
  categoryDetailView.hidden = false;
  renderCategoryHeading(category);
  detailTransactions = [];
  detailTransactionList.replaceChildren();
  document.querySelector("#detail-transaction-count").textContent = "";
  if (isForecast) {
    document.querySelector("#detail-transactions-status").textContent = "Prognosevisning: faktiske posteringer vises, når perioden er afsluttet.";
  } else {
    document.querySelector("#detail-transactions-status").textContent = "Henter posteringer…";
    const [year, month] = monthPicker.value.split("-").map(Number);
    try {
      detailTransactions = await requestJson(`/transactions/month?year=${year}&month=${month}&kind=all&main_category=${encodeURIComponent(category.main_category)}`);
      renderDetailTransactions();
    } catch (error) {
      document.querySelector("#detail-transactions-status").textContent = `Kunne ikke hente posteringer. ${error.message}`;
    }
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function showDashboardFromCategory() {
  categoryDetailView.hidden = true;
  dashboardContent.hidden = false;
  activeDetailCategory = null;
  if (location.hash.startsWith("#kategori/")) history.replaceState({}, "", location.pathname + location.search);
}

function showCategoryFromHash() {
  if (!location.hash.startsWith("#kategori/")) return false;
  const name = decodeURIComponent(location.hash.slice("#kategori/".length));
  const category = currentCategoryData.find((item) => item.main_category === name);
  if (!category) return false;
  openCategoryPage(category, currentIsForecast, false);
  return true;
}

document.querySelector("#category-detail-back").addEventListener("click", () => {
  if (location.hash.startsWith("#kategori/")) history.back();
  else showDashboardFromCategory();
});
window.addEventListener("popstate", () => {
  if (!showCategoryFromHash()) showDashboardFromCategory();
});

const forecastOverridesKey = "bedre-oekonomi-forecast-overrides-v1";
let forecastOverrides = {};
try {
  const saved = JSON.parse(localStorage.getItem(forecastOverridesKey) || "{}");
  if (saved && typeof saved === "object" && !Array.isArray(saved)) forecastOverrides = saved;
} catch {}

function saveForecastOverrides() {
  try {
    localStorage.setItem(forecastOverridesKey, JSON.stringify(forecastOverrides));
  } catch {
    document.querySelector("#scenario-status").textContent = "Prognoseændringen kunne ikke gemmes i browseren.";
  }
}

function monthForecastOverrides() {
  return forecastOverrides[monthPicker.value] || {};
}

function setForecastOverride(category, value) {
  const month = monthPicker.value;
  if (!month) return;
  const overrides = { ...monthForecastOverrides() };
  if (value === null) delete overrides[category];
  else overrides[category] = value;
  if (Object.keys(overrides).length) forecastOverrides[month] = overrides;
  else delete forecastOverrides[month];
  saveForecastOverrides();
}

const scenarioStorageKey = "bedre-oekonomi-scenarios-v1";
let scenarios = [];
let scenarioBase = null;
let editingScenarioId = null;
try {
  const saved = JSON.parse(localStorage.getItem(scenarioStorageKey) || "[]");
  if (Array.isArray(saved)) scenarios = saved.filter(item => item && /^\d{4}-\d{2}$/.test(item.month) && Number.isFinite(item.amount) && item.amount > 0);
} catch {}

function saveScenarios() {
  const status = document.querySelector("#scenario-status");
  try {
    localStorage.setItem(scenarioStorageKey, JSON.stringify(scenarios));
    status.textContent = "";
  } catch {
    status.textContent = "Scenariet kunne ikke gemmes i browseren.";
  }
}

function renderScenario() {
  renderFoodBudget();
  const rows = scenarios.filter(item => item.month === monthPicker.value);
  const list = document.querySelector("#scenario-list");
  const impact = document.querySelector("#scenario-impact");
  list.replaceChildren();
  impact.replaceChildren();
  const extra = rows.filter(item => item.type !== "income").reduce((sum, item) => sum + item.amount, 0);
  const extraIncome = rows.filter(item => item.type === "income").reduce((sum, item) => sum + item.amount, 0);
  for (const item of rows) {
    const row = document.createElement("div");
    row.className = "scenario-row";
    const details = document.createElement("div");
    appendText(details, "strong", "", item.name);
    appendText(details, "span", "category-meta", `${item.type === "income" ? "Indtægt" : "Udgift"} · ${item.category}`);
    row.append(details);
    appendText(row, "span", "", formatAmount(item.amount));
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "secondary-button";
    edit.textContent = "Ret";
    edit.addEventListener("click", () => { void editScenario(item); });
    row.append(edit);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "secondary-button";
    remove.textContent = "Fjern";
    remove.addEventListener("click", () => {
      scenarios = scenarios.filter(scenario => scenario.id !== item.id);
      if (editingScenarioId === item.id) resetScenarioForm();
      saveScenarios();
      renderScenario();
    });
    row.append(remove);
    list.append(row);
  }
  appendText(impact, "p", "", `Fiktive udgifter: ${formatAmount(extra)}`);
  appendText(impact, "p", "", `Fiktive indtægter: ${formatAmount(extraIncome)}`);
  if (!scenarioBase) {
    appendText(impact, "p", "", "Henter månedens grundlag…");
    return;
  }
  const overrides = monthForecastOverrides();
  const amounts = new Map();
  for (const group of scenarioBase.main_categories || []) {
    amounts.set(group.main_category, { base: Number(group.expense_total || 0), extra: 0 });
  }
  for (const item of rows.filter(item => item.type !== "income")) {
    const parent = scenarioParents.get(item.category);
    if (!parent) continue;
    const value = amounts.get(parent) || { base: 0, extra: 0 };
    value.extra += item.amount;
    amounts.set(parent, value);
  }
  let adjustment = 0;
  for (const [name, value] of amounts) {
    if (Object.hasOwn(overrides, name) && Number.isFinite(overrides[name]) && overrides[name] >= 0) {
      adjustment += overrides[name] - value.base;
    }
  }
  const expense = Number(scenarioBase.expense_total) + extra + adjustment;
  const income = Number(scenarioBase.income_total) + extraIncome;
  appendText(impact, "p", "", `Udgifter: ${formatAmount(scenarioBase.expense_total)} → ${formatAmount(expense)}`);
  appendText(impact, "p", "", `Indtægter: ${formatAmount(scenarioBase.income_total)} → ${formatAmount(income)}`);
  appendText(impact, "strong", "", `Netto: ${formatAmount(scenarioBase.net_total)} → ${formatAmount(Number(scenarioBase.net_total) - extra + extraIncome - adjustment)}`);
  const distribution = document.createElement("div");
  distribution.className = "scenario-distribution";
  appendText(distribution, "h3", "", "Prognose pr. hovedkategori");
  appendText(distribution, "p", "category-meta", "Ret grundbeløbet direkte. Fiktive posteringer lægges oveni.");
  for (const [name, value] of [...amounts].sort((a, b) => (b[1].base + b[1].extra) - (a[1].base + a[1].extra))) {
    const hasOverride = Object.hasOwn(overrides, name) && Number.isFinite(overrides[name]) && overrides[name] >= 0;
    if (value.base + value.extra <= 0 && !hasOverride) continue;
    const line = document.createElement("div");
    line.className = "scenario-row scenario-forecast-row";
    appendText(line, "div", "", name);
    const input = document.createElement("input");
    input.type = "number";
    input.min = "0";
    input.max = "99999999";
    input.step = "0.01";
    input.value = String(hasOverride ? overrides[name] : value.base);
    input.setAttribute("aria-label", `Prognose for ${name} i kroner`);
    input.addEventListener("change", () => {
      if (!input.value || !input.checkValidity() || !Number.isFinite(Number(input.value))) {
        input.value = String(hasOverride ? overrides[name] : value.base);
        return;
      }
      const amount = Number(input.value);
      setForecastOverride(name, amount === value.base ? null : amount);
      renderScenario();
    });
    line.append(input);
    if (value.extra) appendText(line, "span", "category-meta", `+ ${formatAmount(value.extra)}`);
    if (hasOverride) {
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "secondary-button";
      reset.textContent = "Nulstil";
      reset.addEventListener("click", () => { setForecastOverride(name, null); renderScenario(); });
      line.append(reset);
    }
    distribution.append(line);
  }
  impact.append(distribution);
}

const scenarioParents = new Map();

let scenarioHierarchy = null;
function fillScenarioCategories() {
  const select = document.querySelector("#scenario-category");
  const type = document.querySelector("#scenario-type").value;
  select.replaceChildren(new Option("Vælg kategori", ""));
  if (!scenarioHierarchy) return;
  const categories = sortCategories(Object.entries(scenarioHierarchy)
    .filter(([parent]) => type === "income" ? parent === "Indtægter" : !["Indtægter", "Indgår ikke i budget og forbrug"].includes(parent))
    .flatMap(([, children]) => children))
    .filter(category => !["Andet (Overførsel)", "Andet (Kontanter)"].includes(category));
  for (const category of categories) select.add(new Option(category, category));
}

async function prepareScenarioCategories() {
  if (scenarioHierarchy) { fillScenarioCategories(); return; }
  try {
    scenarioHierarchy = await requestJson("/category-hierarchy");
    for (const [parent, children] of Object.entries(scenarioHierarchy)) {
      for (const child of children) scenarioParents.set(child, parent);
    }
    fillScenarioCategories();
    renderScenario();
  } catch (error) {
    document.querySelector("#scenario-status").textContent = `Kunne ikke hente kategorier. ${error.message}`;
  }
}

document.querySelector("#scenario-type").addEventListener("change", () => {
  fillScenarioCategories();

});

function resetScenarioForm() {
  editingScenarioId = null;
  document.querySelector("#scenario-form").reset();
  document.querySelector("#scenario-submit").textContent = "Tilføj postering";
  document.querySelector("#scenario-cancel").hidden = true;
  fillScenarioCategories();
}

async function editScenario(item) {
  await prepareScenarioCategories();
  if (!scenarios.some(scenario => scenario.id === item.id) || item.month !== monthPicker.value) return;
  editingScenarioId = item.id;
  document.querySelector("#scenario-type").value = item.type || "expense";
  fillScenarioCategories();
  document.querySelector("#scenario-name").value = item.name;
  document.querySelector("#scenario-category").value = item.category;
  document.querySelector("#scenario-amount").value = item.amount;
  document.querySelector("#scenario-submit").textContent = "Gem ændringer";
  document.querySelector("#scenario-cancel").hidden = false;
  document.querySelector("#scenario-name").focus();
}

document.querySelector("#scenario-cancel").addEventListener("click", resetScenarioForm);

document.querySelector("#scenario-form").addEventListener("submit", event => {
  event.preventDefault();
  const name = document.querySelector("#scenario-name");
  const category = document.querySelector("#scenario-category");
  const amount = document.querySelector("#scenario-amount");
  const value = Number(amount.value);
  if (!name.value.trim() || !category.value || !Number.isFinite(value) || value <= 0 || !monthPicker.value) return;
  const values = { month: monthPicker.value, name: name.value.trim(), category: category.value, amount: value, type: document.querySelector("#scenario-type").value };
  if (editingScenarioId) {
    const item = scenarios.find(scenario => scenario.id === editingScenarioId && scenario.month === monthPicker.value);
    if (!item) { resetScenarioForm(); return; }
    Object.assign(item, values);
    resetScenarioForm();
  } else {
    scenarios.push({ id: crypto.randomUUID(), ...values });
    name.value = "";
    amount.value = "";
  }
  saveScenarios();
  renderScenario();
});

function setCategoryView(mode) {
  categoryViewMode = mode;
  renderFoodBudget();
  const spendingButton = document.querySelector("#view-spending");
  const budgetButton = document.querySelector("#view-forecast");
  spendingButton.setAttribute("aria-pressed", String(mode === "spending"));
  budgetButton.setAttribute("aria-pressed", String(mode === "scenario"));
  renderCategories(currentCategoryData, currentIsForecast);
  loadComparison();
  if (mode === "scenario") prepareScenarioCategories();
}


function renderUpcomingBills() {
  billsList.replaceChildren();

  const today = new Date();
  const currentMonthKey = [
    today.getFullYear(),
    String(today.getMonth() + 1).padStart(2, "0"),
  ].join("-");

  const currentMonthBills = upcomingBills.filter(
    bill => bill.expected_date.slice(0, 7) === currentMonthKey,
  );

  emptyBills.hidden = currentMonthBills.length > 0;

  const sortedBills = [...currentMonthBills].sort((a, b) => {
    return a.expected_date.localeCompare(b.expected_date)
      || a.category.localeCompare(b.category, "da");
  });

  const monthlyGroups = new Map();

  for (const bill of sortedBills) {
    const monthKey = bill.expected_date.slice(0, 7);

    if (!monthlyGroups.has(monthKey)) {
      monthlyGroups.set(monthKey, []);
    }

    monthlyGroups.get(monthKey).push(bill);
  }

  for (const [monthKey, bills] of monthlyGroups) {
    const [year, month] = monthKey.split("-").map(Number);
    const monthGroup = document.createElement("section");
    monthGroup.className = "bill-month-group";

    const monthHeader = document.createElement("div");
    monthHeader.className = "bill-month-header";

    appendText(
      monthHeader,
      "h3",
      "bill-month-heading",
      formatMonth(year, month),
    );

    const monthTotal = bills.reduce(
      (sum, bill) => sum + Number(bill.estimated_amount || 0),
      0,
    );

    appendText(
      monthHeader,
      "span",
      "bill-month-total",
      formatAmount(monthTotal),
    );

    monthGroup.append(monthHeader);

    for (const bill of bills) {
      const row = document.createElement("article");
      row.className = "bill-row";

      const details = document.createElement("div");
      details.className = "bill-details";

      appendText(details, "span", "bill-merchant", bill.merchant);
      appendText(
        details,
        "span",
        "bill-meta",
        `${formatDate(bill.expected_date)} · ${bill.account_name || "Konto ikke angivet"} · ${bill.category}`,
      );

      row.append(details);
      appendText(row, "span", "bill-amount", formatAmount(bill.estimated_amount));

      const evidence = document.createElement("details");
      evidence.className = "bill-evidence";

      appendText(
        evidence,
        "summary",
        "",
        `Grundlag: ${bill.occurrences} betalinger`,
      );

      const sampleList = document.createElement("ul");

      for (const sample of bill.recent_occurrences) {
        appendText(
          sampleList,
          "li",
          "",
          `${formatDate(sample.date)} · ${formatAmount(sample.amount)}`,
        );
      }

      evidence.append(sampleList);
      row.append(evidence);
      monthGroup.append(row);
    }

    billsList.append(monthGroup);
  }
}

const availableExpenseCategories = new Set([
  "Boliglån",
  "El",
  "Husforsikring",
  "Forsikringer (Andet)",
  "Fagforening, A-kasse og lønsikring",
  "Lån og gæld (Andet)",
  "Varme",
  "Vand",
  "Renovation",
]);

function isAvailableExpense(bill, month) {
  return isWithinAvailablePeriod(bill.expected_date, month)
    && availableExpenseCategories.has(bill.category);
}

let foodBudgetRequest = 0;
let foodBudgetBase = null;

function renderFoodBudget() {
  if (!foodBudgetBase || foodBudgetBase.month !== monthPicker.value) return;
  const budget = foodBudgetBase.data;
  const simulated = categoryViewMode === "scenario"
    ? scenarios.filter(item => item.month === monthPicker.value && item.type !== "income" && item.category === "Dagligvarer")
      .reduce((sum, item) => sum + item.amount, 0)
    : 0;
  const spent = Number(budget.spent) + simulated;
  const limit = Number(budget.budget);
  const remaining = limit - spent;
  const percent = limit > 0 ? spent / limit * 100 : 0;
  document.querySelector("#food-budget-period").textContent = `${formatDate(budget.start)} – ${formatDate(budget.end)}`;
  document.querySelector("#food-budget-spent").textContent = formatAmount(spent);
  document.querySelector("#food-budget-limit").textContent = `af ${formatAmount(limit)}`;
  const track = document.querySelector("#food-budget-progress");
  track.setAttribute("aria-valuenow", String(Math.round(Math.min(100, percent))));
  track.setAttribute("aria-valuetext", `${formatAmount(spent)} af ${formatAmount(limit)}`);
  track.classList.toggle("over-budget", remaining < 0);
  document.querySelector("#food-budget-fill").style.width = `${Math.min(100, percent)}%`;
  document.querySelector("#food-budget-remaining").textContent = (remaining < 0
    ? `${formatAmount(-remaining)} over budget · ${Math.round(percent)} % brugt`
    : `${formatAmount(remaining)} tilbage · ${Math.round(percent)} % brugt`)
    + (simulated ? ` · heraf prognose ${formatAmount(simulated)}` : "");
}
async function loadFoodBudget() {
  const request = ++foodBudgetRequest;
  const selectedMonth = monthPicker.value;
  const status = document.querySelector("#food-budget-status");
  const content = document.querySelector("#food-budget-content");
  const today = new Date();
  const [year, month] = selectedMonth.split("-").map(Number);
  if (!year || !month) return;
  const isCurrentMonth = year === today.getFullYear() && month === today.getMonth() + 1;
  // Other months show the first Friday-to-Thursday budget week starting in that month.
  const firstDay = new Date(Date.UTC(year, month - 1, 1));
  const firstFriday = 1 + (5 - firstDay.getUTCDay() + 7) % 7;
  const day = isCurrentMonth ? today.getDate() : firstFriday + 6;
  const asOf = `${selectedMonth}-${String(day).padStart(2, "0")}`;
  document.querySelector("#food-budget-heading").textContent =
    isCurrentMonth ? "Madbudget denne uge" : "Madbudget for ugen";
  status.textContent = "Henter ugens forbrug…";
  status.hidden = false;
  content.hidden = true;
  try {
    const budget = await requestJson(`/food-budget/weekly?as_of=${asOf}`);
    if (request !== foodBudgetRequest || selectedMonth !== monthPicker.value) return;
    foodBudgetBase = { month: selectedMonth, data: budget };
    renderFoodBudget();
    status.hidden = true;
    content.hidden = false;
  } catch (error) {
    if (request !== foodBudgetRequest || selectedMonth !== monthPicker.value) return;
    status.textContent = `Kunne ikke hente madforbruget. ${error.message}`;
    status.hidden = false;
    content.hidden = true;
  }
}

function isWithinAvailablePeriod(date, month) {
  return date.startsWith(month + "-") && Number(date.slice(8, 10)) <= 25;
}

function availableBreakdown(summary, bills, month) {
  const income = Number(summary?.income_total || 0);
  const booked = (summary?.categories || [])
    .filter(item => availableExpenseCategories.has(item.category))
    .reduce((sum, item) => sum + Number(item.expense_total || 0), 0);
  const expected = bills.filter(bill => isAvailableExpense(bill, month))
    .reduce((sum, bill) => sum + Number(bill.estimated_amount || 0), 0);
  return { income, booked, expected, available: income - booked - expected };
}

function renderMonthlyTotals(summary, month, isForecast = false) {
  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

  const fixedForecast = !isForecast
    && month === currentMonth
    && upcomingBillsLoaded
    ? upcomingBills
        .filter(bill => bill.expected_date.startsWith(`${month}-`))
        .reduce((sum, bill) => sum + Number(bill.estimated_amount || 0), 0)
    : 0;

  const income = Number(summary.income_total || 0);
  const expenses = Number(summary.expense_total || 0) + fixedForecast;
  const net = income - expenses;

  document.querySelector("#income-total").textContent = formatAmount(income);
  document.querySelector("#expense-total").textContent = formatAmount(expenses);

  const netElement = document.querySelector("#net-total");
  netElement.textContent = formatAmount(net);
  netElement.classList.toggle("negative", net < 0);
  netElement.classList.toggle("positive", net >= 0);
}

function renderAvailableAmount() {
  const card = document.querySelector("#available-card");
  const [selectedYear, selectedMonth] = monthPicker.value.split("-").map(Number);
  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  if (!currentSummary || !upcomingBillsLoaded || monthPicker.value !== currentMonth) {
    card.hidden = true;
    return;
  }

  const { available } = availableBreakdown(currentSummary, upcomingBills, monthPicker.value);
  const amountElement = document.querySelector("#available-total");
  amountElement.textContent = formatAmount(available);
  amountElement.classList.toggle("negative", available < 0);
  amountElement.classList.toggle("positive", available >= 0);
  card.hidden = false;
  card.querySelector(".card-footnote").textContent =
    `Indtægter minus faste udgifter og forventede betalinger til og med 25.`;
}

function showTransactionDialog(title, period, status) {
  transactionDialogTitle.textContent = title;
  transactionDialogPeriod.textContent = period;
  transactionDialogStatus.textContent = status;
  transactionDialogList.replaceChildren();
  transactionsDialog.showModal();
}

async function openMonthTransactions(kind, category = null) {
  const [year, month] = monthPicker.value.split("-").map(Number);
  if (!year || !month) return;
  const title = category || (kind === "income" ? "Indtægter"
    : kind === "expense" ? "Udgifter" : "Månedens posteringer");
  showTransactionDialog(title, formatMonth(year, month), "Henter posteringer…");
  try {
    const categoryQuery = category ? `&category=${encodeURIComponent(category)}` : "";
    const rows = await requestJson(`/transactions/month?year=${year}&month=${month}&kind=${kind}${categoryQuery}`);
    transactionDialogList.replaceChildren();
    transactionDialogStatus.textContent = rows.length
      ? `${rows.length} ${rows.length === 1 ? "postering" : "posteringer"}`
      : "Der er ingen posteringer af denne type i den valgte måned.";
    for (const transaction of rows) {
      const row = document.createElement("article");
      row.className = "transaction-row";
      const details = document.createElement("div");
      details.className = "transaction-details";
      appendText(details, "span", "transaction-merchant", transaction.merchant);
      appendText(details, "span", "transaction-meta",
        `${formatDate(transaction.date)} · ${transaction.account_name || "Konto ikke angivet"} · ${transaction.category}`);
      row.append(details);
      appendText(row, "span", `transaction-amount ${Number(transaction.amount) > 0 ? "positive" : "negative"}`,
        formatAmount(transaction.amount));
      addTransactionCategoryEditor(row, transaction, updated => {
        details.querySelector(".transaction-meta").textContent =
          `${formatDate(updated.date)} · ${updated.account_name || "Konto ikke angivet"} · ${updated.category}`;
      });
      transactionDialogList.append(row);
    }
  } catch (error) {
    transactionDialogStatus.textContent = `Kunne ikke hente posteringerne. ${error.message}`;
  }
}

let availableDialogRequest = 0;

async function renderAvailableTransactions() {
  const request = ++availableDialogRequest;
  const [year, month] = monthPicker.value.split("-").map(Number);
  const selectedMonth = monthPicker.value;
  transactionDialogList.replaceChildren();
  transactionDialogStatus.textContent = "Henter posteringer…";
  try {
    const rows = await requestJson(`/transactions/month?year=${year}&month=${month}&kind=all`);
    if (request !== availableDialogRequest || !transactionsDialog.open || monthPicker.value !== selectedMonth) return;
    const income = rows.filter(row => Number(row.amount) > 0);
    const incomeTotal = income.reduce((sum, row) => sum + Number(row.amount), 0);
    const booked = rows.filter(row => Number(row.amount) < 0 && availableExpenseCategories.has(row.category));
    const expected = upcomingBills.filter(bill => isAvailableExpense(bill, selectedMonth));
    const bookedTotal = booked.reduce((sum, row) => sum + Math.abs(Number(row.amount)), 0);
    const expectedTotal = expected.reduce((sum, row) => sum + Number(row.estimated_amount), 0);
    transactionDialogStatus.textContent = `Bogførte udgifter: ${formatAmount(bookedTotal)} · Forventede betalinger: ${formatAmount(expectedTotal)}`;
    const calculation = document.createElement("p");
    calculation.className = "transaction-meta";
    const breakdown = availableBreakdown(currentSummary, upcomingBills, selectedMonth);
    calculation.textContent = `Indtægter ${formatAmount(breakdown.income)} − bogførte faste udgifter ${formatAmount(breakdown.booked)} − forventede faste betalinger ${formatAmount(breakdown.expected)} = ${formatAmount(breakdown.available)}.`;
    transactionDialogList.append(calculation);
    const incomeSection = document.createElement("section");
    appendText(incomeSection, "h3", "available-section-title", `Indtægter · ${formatAmount(incomeTotal)}`);
    if (!income.length) appendText(incomeSection, "p", "transaction-meta", "Ingen indtægter i den valgte måned.");
    for (const transaction of income) {
      const row = document.createElement("article");
      row.className = "transaction-row";
      const details = document.createElement("div");
      details.className = "transaction-details";
      appendText(details, "span", "transaction-merchant", transaction.merchant);
      appendText(details, "span", "transaction-meta", `${formatDate(transaction.date)} · ${transaction.account_name || "Konto ikke angivet"} · ${transaction.category}`);
      row.append(details);
      appendText(row, "span", "transaction-amount positive", formatAmount(transaction.amount));
      addTransactionCategoryEditor(row, transaction, () => { void renderAvailableTransactions(); });
      incomeSection.append(row);
    }
    transactionDialogList.append(incomeSection);
    const bookedSection = document.createElement("section");
    appendText(bookedSection, "h3", "available-section-title", `Bogførte udgifter · ${formatAmount(-bookedTotal)}`);
    if (!booked.length) appendText(bookedSection, "p", "transaction-meta", "Ingen bogførte udgifter i de valgte kategorier i måneden.");
    for (const transaction of booked) {
      const row = document.createElement("article");
      row.className = "transaction-row";
      const details = document.createElement("div");
      details.className = "transaction-details";
      appendText(details, "span", "transaction-merchant", transaction.merchant);
      const meta = appendText(details, "span", "transaction-meta",
        `${formatDate(transaction.date)} · ${transaction.account_name || "Konto ikke angivet"} · ${transaction.category}`);
      row.append(details);
      appendText(row, "span", "transaction-amount negative", formatAmount(transaction.amount));
      addTransactionCategoryEditor(row, transaction, updated => {
        meta.textContent = `${formatDate(updated.date)} · ${updated.account_name || "Konto ikke angivet"} · ${updated.category}`;
        void renderAvailableTransactions();
      });
      bookedSection.append(row);
    }
    transactionDialogList.append(bookedSection);
    const expectedSection = document.createElement("section");
    appendText(expectedSection, "h3", "available-section-title", "Forventede faste betalinger");
    if (!expected.length) appendText(expectedSection, "p", "transaction-meta", "Ingen forventede betalinger i de valgte kategorier til og med den 25.");
    for (const payment of expected) {
      const row = document.createElement("article");
      row.className = "transaction-row";
      const details = document.createElement("div");
      details.className = "transaction-details";
      appendText(details, "span", "transaction-merchant", payment.merchant);
      appendText(details, "span", "transaction-meta",
        `${formatDate(payment.expected_date)} · ${payment.account_name || "Konto ikke angivet"} · ${payment.category}`);
      row.append(details);
      appendText(row, "span", "transaction-amount negative", `−${formatAmount(payment.estimated_amount)}`);
      if (payment.transaction_id) {
        const source = {
          id: payment.transaction_id, merchant: payment.merchant, category: payment.category,
        };
        addTransactionCategoryEditor(row, source, () => {
          // The editor refreshes estimates after saving the source transaction.
        });
        row.querySelector(".transaction-category-editor > summary").textContent = "Skift kategori på seneste postering";
      }
      expectedSection.append(row);
    }
    transactionDialogList.append(expectedSection);
  } catch (error) {
    if (request === availableDialogRequest) transactionDialogStatus.textContent = `Kunne ikke hente posteringerne. ${error.message}`;
  }
}

function openUpcomingPayments() {
  const [year, month] = monthPicker.value.split("-").map(Number);
  showTransactionDialog("Rådighedsbeløb", formatMonth(year, month), "");
  void renderAvailableTransactions();
}

async function loadUpcomingBills() {
  const billsError = document.querySelector("#bills-error");
  const billsTotal = document.querySelector("#bills-total");
  billsError.hidden = true;
  try {
    const result = await requestJson("/forecast/upcoming-bills?days_ahead=365");
    upcomingBills = result.bills;
    upcomingBillsLoaded = true;
    billsTotal.textContent = `12 mdr. · ca. ${formatAmount(result.estimated_total)}`;
    renderUpcomingBills();
    renderAvailableAmount();
  } catch (error) {
    billsTotal.textContent = "—";
    emptyBills.hidden = true;
    billsError.textContent = `Kunne ikke hente estimaterne. ${error.message}`;
    billsError.hidden = false;
    renderAvailableAmount();
  }
}

async function loadMonth({ background = false } = {}) {
  const [year, month] = monthPicker.value.split("-").map(Number);
  if (!year || !month) return;
  document.querySelector("#selected-month").textContent = formatMonth(year, month);
  scenarioBase = null;

  if (!background) {
    loadingMessage.hidden = false;
    errorMessage.hidden = true;
    dashboardContent.hidden = true;
  }

  try {
    const now = new Date();
    const isForecast = year > now.getFullYear()
      || (year === now.getFullYear() && month > now.getMonth() + 1);
    const lastCompleteMonth = new Date(now.getFullYear(), now.getMonth(), 0);
    const historyFrom = `${lastCompleteMonth.getFullYear() - 2}-01-01`;
    const historyTo = `${lastCompleteMonth.getFullYear()}-${String(lastCompleteMonth.getMonth() + 1).padStart(2, "0")}-${String(lastCompleteMonth.getDate()).padStart(2, "0")}`;
    const url = isForecast
      ? `/forecast/monthly?forecast_year=${year}&forecast_month=${month}&history_from=${historyFrom}&history_to=${historyTo}`
      : `/transactions/summary?year=${year}&month=${month}`;
    const result = await requestJson(url);
    const summary = isForecast
      ? {
          ...result,
          expense_total: result.expense_forecast,
          income_total: result.income_forecast,
          net_total: result.net_forecast,
          main_categories: result.main_categories.map((category) => ({
            main_category: category.main_category,
            transaction_count: 0,
            expense_total: category.expense_forecast,
            income_total: category.income_forecast,
            subcategories: category.subcategories.map((subcategory) => ({
              category: subcategory.category,
              expense_total: subcategory.expense_forecast,
            })),
          })),
        }
      : result;
    currentSummary = isForecast ? null : summary;
    scenarioBase = {
      ...summary,
      categories: isForecast
        ? summary.main_categories.flatMap(group => group.subcategories || [])
        : summary.categories,
    };

    document.querySelector("#expense-total").textContent = formatAmount(summary.expense_total);
    document.querySelector("#income-total").textContent = formatAmount(summary.income_total);
    document.querySelector("#income-label").textContent = isForecast ? "Prognose indtægter" : "Indtægter";
    document.querySelector("#expense-label").textContent = isForecast ? "Prognose udgifter" : "Udgifter";
    document.querySelector("#net-label").textContent = isForecast ? "Prognose netto" : "Netto";
    document.querySelectorAll(".summary-grid [data-transaction-kind]").forEach((card) => {
      card.disabled = isForecast;
      card.setAttribute("aria-label", isForecast
        ? `${card.querySelector(".card-label").textContent.trim()}, prognosetal`
        : `Vis ${card.querySelector(".card-label").textContent.trim().toLowerCase()} for ${formatMonth(year, month)}`);
    });
    const forecastNote = document.querySelector("#forecast-note");
    forecastNote.hidden = !isForecast;
    forecastNote.textContent = isForecast
      ? "Dette er et estimat, ikke faktiske posteringer. Når historik for samme kalendermåned findes, bruges den til at afspejle sæsonudsving; ellers bruges gennemsnittet af historikken. Store enkeltudgifter kan udelades, hvis de ligger markant over det sædvanlige niveau. De faktiske posteringer ændres ikke, og prognosen påvirker ikke rådighedsbeløbet."
      : "";
    const excludedExpenses = isForecast ? result.excluded_one_off_expenses || [] : [];
    const outlierDetails = document.querySelector("#forecast-outliers");
    const outlierList = document.querySelector("#forecast-outlier-list");
    outlierList.replaceChildren();
    outlierDetails.hidden = excludedExpenses.length === 0;
    document.querySelector("#forecast-outlier-count").textContent =
      `${excludedExpenses.length} store enkeltudgifter udeladt fra prognosen`;
    for (const expense of excludedExpenses) {
      appendText(
        outlierList,
        "li",
        "",
        `${formatDate(expense.date)} · ${expense.merchant} · ${expense.category}: ${formatAmount(expense.amount)} (grænse ${formatAmount(expense.threshold)})`,
      );
    }
    const netElement = document.querySelector("#net-total");
    netElement.textContent = formatAmount(summary.net_total);
    netElement.classList.toggle("negative", Number(summary.net_total) < 0);
    netElement.classList.toggle("positive", Number(summary.net_total) >= 0);
    document.querySelector("#categories-heading").textContent = isForecast
      ? "Prognose pr. kategori"
      : "Forbrug pr. kategori";
    renderAvailableAmount();

    renderCategories(summary.main_categories || [], isForecast);
    if (categoryViewMode === "scenario") renderScenario();
    if (!background && location.hash.startsWith("#kategori/")) showCategoryFromHash();

    const excludedCount = isForecast ? 0 : summary.excluded_from_budget?.transaction_count || 0;
    const excludedNote = document.querySelector("#excluded-note");
    excludedNote.hidden = excludedCount === 0;
    excludedNote.textContent = excludedCount
      ? `${excludedCount} posteringer uden for budgettet er udeladt fra totalerne.`
      : "";

    if (!background) {
      loadingMessage.hidden = true;
      dashboardContent.hidden = !categoryDetailView.hidden;
    }
    // Comparisons are optional and should never delay the main overview.
    void loadComparison();
  } catch (error) {
    if (background) return;
    loadingMessage.hidden = true;
    errorMessage.textContent = `Kunne ikke hente månedens økonomi. ${error.message}`;
    errorMessage.hidden = false;
  }
}

const today = new Date();
monthPicker.value = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}`;
monthPicker.addEventListener("change", () => { resetScenarioForm(); void loadMonth(); void loadFoodBudget(); });
bankSyncButton.addEventListener("click", async () => {
  const progress = document.querySelector("#bank-sync-progress");
  const elapsed = document.querySelector("#bank-sync-elapsed");
  const syncInfo = document.querySelector("#bank-sync-info");
const syncDetails = document.querySelector("#bank-sync-details");

syncInfo.hidden = true;
syncDetails.hidden = true;
syncInfo.setAttribute("aria-expanded", "false");
syncDetails.textContent = "";

syncInfo.onclick = () => {
  const isExpanded = syncInfo.getAttribute("aria-expanded") === "true";
  syncInfo.setAttribute("aria-expanded", String(!isExpanded));
  syncDetails.hidden = isExpanded;
};
  if (bankSyncButton.disabled) return;
  bankSyncButton.disabled = true;
  bankSyncButton.hidden = true;
  bankSyncStatus.textContent = "";
  progress.hidden = false;
  const started = Date.now();
  function updateElapsed() {
    const seconds = Math.floor((Date.now() - started) / 1000);
    elapsed.textContent = `Afventer banken og lagring i Lakebase… ${seconds} sek.`;
  }
  updateElapsed();
  const timer = setInterval(updateElapsed, 1000);
  try {
    const result = await requestJson("/bank/sync", { method: "POST" });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
bankSyncStatus.textContent = `${result.inserted} nye posteringer`;

const timingText = Object.entries(result.timings || {})
  .filter(([label]) => label !== "samlet server")
  .map(([label, duration]) => `${label}: ${Number(duration).toLocaleString("da-DK")} sek.`);

syncDetails.textContent = `${result.inserted} nye posteringer · ${seconds} sek.${timingText.length ? ` · ${timingText.join(" · ")}` : ""}`;
syncInfo.hidden = false;
    // Balances can change even when no new transactions were imported.
    void loadBalanceAlerts();
    if (result.review > 0) void updateDuplicateLink();
    if (result.inserted > 0) {
      await Promise.all([loadMonth({ background: true }), loadUpcomingBills(), loadFoodBudget()]);
      if (typeof loadReviewCount === "function") await loadReviewCount();
      if (reviewPanel?.open) await loadReview();
    }
  } catch (error) {
    bankSyncStatus.textContent = `Kunne ikke hente posteringer efter ${((Date.now() - started) / 1000).toFixed(1)} sek. ${error.message}`;
  } finally {
    clearInterval(timer);
    progress.hidden = true;
    bankSyncButton.hidden = false;
    bankSyncButton.disabled = false;
  }
});
const duplicateLink = document.querySelector("#bank-duplicates-open");
const duplicateDialog = document.querySelector("#duplicate-dialog");
const duplicateList = document.querySelector("#duplicate-list");
const duplicateStatus = document.querySelector("#duplicate-status");

async function updateDuplicateLink() {
  try {
    const rows = await requestJson("/bank/duplicates");
    duplicateLink.hidden = rows.length === 0;
    duplicateLink.textContent = `${rows.length} mulige dubletter`;
    return rows;
  } catch {
    return [];
  }
}

async function showDuplicates() {
  duplicateList.replaceChildren();
  duplicateStatus.textContent = "Henter mulige dubletter…";
  if (!duplicateDialog.open) duplicateDialog.showModal();
  try {
    const rows = await requestJson("/bank/duplicates");
    duplicateStatus.textContent = rows.length ? "" : "Ingen mulige dubletter tilbage.";
    for (const item of rows) {
      const card = document.createElement("article");
      card.className = "duplicate-card";
      for (const [label, entry] of [["Ny postering", item.incoming], ["Eksisterende postering", item.existing]]) {
        appendText(card, "strong", "", label);
        appendText(card, "p", "transaction-meta", entry
          ? `${entry.merchant} · ${formatDate(entry.date)} · ${entry.account_name || "Ukendt konto"} · ${formatAmount(entry.amount)}`
          : "Den eksisterende postering findes ikke længere.");
      }
      const actions = document.createElement("div");
      actions.className = "duplicate-actions";
      for (const [label, decision] of [["Dublet – spring over", "duplicate"], ["Ikke dublet – gem", "keep"]]) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "secondary-button";
        button.textContent = label;
        button.addEventListener("click", async () => {
          for (const action of actions.querySelectorAll("button")) action.disabled = true;
          duplicateStatus.textContent = "Gemmer dit valg…";
          try {
            await requestJson(`/bank/duplicates/${encodeURIComponent(item.id)}`, {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ decision }),
            });
            card.remove();
            duplicateStatus.textContent = duplicateList.children.length ? "Valg gemt." : "Alle mulige dubletter er gennemgået.";
            await updateDuplicateLink();
            if (decision === "keep") await Promise.all([loadMonth({ background: true }), loadFoodBudget()]);
          } catch (error) {
            duplicateStatus.textContent = `Kunne ikke gemme valget. ${error.message}`;
            for (const action of actions.querySelectorAll("button")) action.disabled = false;
          }
        });
        actions.append(button);
      }
      card.append(actions);
      duplicateList.append(card);
    }
  } catch (error) {
    duplicateStatus.textContent = `Kunne ikke hente dubletter. ${error.message}`;
  }
}
duplicateLink.addEventListener("click", showDuplicates);
document.querySelector("#duplicate-close").addEventListener("click", () => duplicateDialog.close());
duplicateDialog.addEventListener("click", event => { if (event.target === duplicateDialog) duplicateDialog.close(); });
document.querySelectorAll("[data-comparison]").forEach(button => {
  button.addEventListener("click", () => {
    comparisonMode = button.dataset.comparison;
    document.querySelectorAll("[data-comparison]").forEach(item =>
      item.setAttribute("aria-pressed", String(item === button)));
    renderCategories(currentCategoryData, currentIsForecast);
    loadComparison();
  });
});
document.querySelector("#view-spending").addEventListener("click", () => setCategoryView("spending"));
document.querySelector("#view-forecast").addEventListener("click", () => setCategoryView("scenario"));
document.querySelectorAll("[data-transaction-kind]").forEach((card) => {
  card.addEventListener("click", () => openMonthTransactions(card.dataset.transactionKind));
});
document.querySelector("#available-card").addEventListener("click", openUpcomingPayments);
document.querySelector("#transactions-dialog-close").addEventListener("click", () => transactionsDialog.close());
transactionsDialog.addEventListener("click", (event) => {
  if (event.target === transactionsDialog) transactionsDialog.close();
});
async function loadBalanceAlerts() {
  const panel = document.querySelector("#balance-alerts");
  try {
    const result = await requestJson("/bank/balance-alerts");
    panel.replaceChildren();
    panel.hidden = !result.alerts.length && !result.errors.length;
    if (result.alerts.length) {
      appendText(panel, "h2", "", "Konti under saldogrænsen");
      for (const item of result.alerts) {
        const line = document.createElement("p");
        line.className = "balance-alert-row";
        appendText(line, "strong", "", item.name);
        appendText(line, "span", "", `${formatAmount(item.amount)} · Grænse ${formatAmount(item.limit)}`);
        panel.append(line);
      }
    }
    if (result.errors.length) appendText(panel, "p", "transaction-meta", `Kunne ikke hente saldo: ${result.errors.join(", ")}.`);
  } catch (error) {
    panel.replaceChildren();
    panel.hidden = false;
    appendText(panel, "p", "transaction-meta", `Saldooversigten kunne ikke hentes. ${error.message}`);
  }
}
// Render the main overview first. Secondary sections can load afterwards.
async function loadDashboard() {
  await loadMonth();
  void loadBalanceAlerts();
  await loadUpcomingBills();
  await loadFoodBudget();
  await updateDuplicateLink();
  await loadReviewCount();
}
void loadDashboard();

let refreshingDashboard = false;
let secondaryRefresh = null;
async function refreshDashboard() {
  if (refreshingDashboard) return;
  refreshingDashboard = true;
  try {
    await loadMonth({ background: true });
    // Secondary sections refresh independently of the pull indicator.
    if (!secondaryRefresh) {
      secondaryRefresh = Promise.allSettled([
        loadUpcomingBills(), loadFoodBudget(), loadBalanceAlerts(), updateDuplicateLink(), loadReviewCount(),
        ...(reviewPanel.open ? [loadReview()] : []),
      ]).finally(() => { secondaryRefresh = null; });
    }
  } finally {
    refreshingDashboard = false;
  }
}
(function enablePullRefresh() {
  const indicator = document.querySelector("#pull-refresh");
  const label = document.querySelector("#pull-refresh-label");
  let startY = null;
  let startX = null;
  let distance = 0;
  let pulling = false;
  const threshold = 75;

  function reset() {
    startY = startX = null;
    distance = 0;
    pulling = false;
    indicator.hidden = true;
    indicator.classList.remove("ready", "refreshing");
  }

  document.addEventListener("touchstart", event => {
    if (refreshingDashboard || event.touches.length !== 1 || window.scrollY > 0
      || document.querySelector("dialog[open]")
      || event.target.closest("input, select, textarea, button, a, [contenteditable], .transaction-list, .detail-category-filters")) {
      return;
    }
    startY = event.touches[0].clientY;
    startX = event.touches[0].clientX;
    distance = 0;
    pulling = false;
  }, { passive: true });

  document.addEventListener("touchmove", event => {
    if (startY === null || event.touches.length !== 1) return;
    const dy = event.touches[0].clientY - startY;
    const dx = Math.abs(event.touches[0].clientX - startX);
    if (!pulling && (dy <= 0 || dx > Math.abs(dy))) { reset(); return; }
    if (window.scrollY > 0 && !pulling) { reset(); return; }
    if (dy < 8 && !pulling) return;
    pulling = true;
    if (event.cancelable) event.preventDefault();
    distance = Math.max(0, dy);
    indicator.hidden = false;
    indicator.classList.toggle("ready", distance >= threshold);
    label.textContent = distance >= threshold ? "Slip for at opdatere" : "Træk ned for at opdatere";
  }, { passive: false });

  document.addEventListener("touchend", async () => {
    if (!pulling || distance < threshold) { reset(); return; }
    startY = startX = null;
    pulling = false;
    indicator.classList.remove("ready");
    indicator.classList.add("refreshing");
    label.textContent = "Opdaterer…";
    try {
      await refreshDashboard();
    } finally {
      reset();
    }
  }, { passive: true });
  document.addEventListener("touchcancel", reset, { passive: true });
})();



let reviewOffset = 0;
const reviewList = document.querySelector("#review-list");
const reviewStatus = document.querySelector("#review-status");
const reviewProgress = document.querySelector("#review-progress");
const reviewNext = document.querySelector("#review-next");
const reviewPanel = document.querySelector("#review-panel");
const reviewCountBadge = document.querySelector("#review-count-badge");
const reviewIndicator = document.querySelector("#review-indicator");
const reviewSummaryStatus = document.querySelector("#review-summary-status");
const reviewBulkToolbar = document.querySelector("#review-bulk-toolbar");
const reviewSelectAll = document.querySelector("#review-select-all");
const reviewBulkCategory = document.querySelector("#review-bulk-category");
const reviewBulkApply = document.querySelector("#review-bulk-apply");
const reviewSelectedCount = document.querySelector("#review-selected-count");

function updateBulkSelection() {
  const checkboxes = [...reviewList.querySelectorAll(".review-select")];
  const selected = checkboxes.filter((checkbox) => checkbox.checked).length;
  reviewBulkToolbar.hidden = checkboxes.length === 0;
  reviewSelectAll.checked = checkboxes.length > 0 && selected === checkboxes.length;
  reviewSelectAll.indeterminate = selected > 0 && selected < checkboxes.length;
  reviewSelectedCount.textContent = selected > 200
    ? "Vælg højst 200 ad gangen"
    : selected ? `${selected} valgt` : "";
  reviewBulkApply.disabled = selected === 0 || selected > 200 || !reviewBulkCategory.value;
}

reviewSelectAll.addEventListener("change", () => {
  reviewList.querySelectorAll(".review-select").forEach((checkbox) => {
    checkbox.checked = reviewSelectAll.checked;
  });
  updateBulkSelection();
});
reviewBulkCategory.addEventListener("change", updateBulkSelection);
reviewBulkApply.addEventListener("click", async () => {
  const selectedIds = [...reviewList.querySelectorAll(".review-select:checked")]
    .map((checkbox) => Number(checkbox.dataset.transactionId));
  if (!selectedIds.length || !reviewBulkCategory.value) return;
  reviewBulkApply.disabled = true;
  reviewBulkCategory.disabled = true;
  reviewSelectAll.disabled = true;
  reviewProgress.hidden = false;
  reviewStatus.textContent = `Opdaterer ${selectedIds.length} posteringer i Lakebase…`;
  try {
    const result = await requestJson("/transactions/categories", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transaction_ids: selectedIds, category: reviewBulkCategory.value }),
    });
    reviewOffset = 0;
    await Promise.all([loadMonth(), loadUpcomingBills(), loadReview(), loadFoodBudget()]);
    reviewStatus.textContent = `${result.updated} posteringer blev opdateret. Overblikket er genindlæst.`;
  } catch (error) {
    reviewStatus.textContent = `Kunne ikke opdatere posteringerne. ${error.message}`;
  } finally {
    reviewProgress.hidden = true;
    reviewBulkCategory.disabled = false;
    reviewSelectAll.disabled = false;
    updateBulkSelection();
  }
});

async function loadReviewCount() {
  try {
    const result = await requestJson("/transactions/uncategorized/count");
    const count = Number(result.count || 0);
    reviewCountBadge.hidden = count === 0;
    reviewCountBadge.textContent = String(count);
    reviewIndicator.textContent = count === 0 ? "✓" : "≡";
    reviewIndicator.classList.toggle("has-pending", count > 0);
    reviewSummaryStatus.textContent = count === 0
      ? "Alle posteringer er kategoriseret"
      : `${count} ${count === 1 ? "postering afventer" : "posteringer afventer"}`;
    reviewPanel.classList.toggle("review-complete", count === 0);
    return count;
  } catch (error) {
    reviewSummaryStatus.textContent = "Kunne ikke hente status";
    reviewStatus.textContent = error.message;
    return null;
  }
}
async function loadReview(reset = true) {
  if (reset) {
    reviewOffset = 0;
    reviewList.replaceChildren();
  }
  reviewStatus.textContent = "Henter posteringer…";
  reviewNext.hidden = true;
  try {
    const count = await loadReviewCount();
    if (count === 0) {
      reviewList.replaceChildren();
      updateBulkSelection();
      reviewStatus.textContent = "Ingen posteringer kræver handling.";
      return;
    }
    const categories = await requestJson("/categories");
    if (reviewBulkCategory.options.length === 1) {
      for (const category of sortCategories(categories)) {
        if (!category.startsWith("Ingen kategori")) reviewBulkCategory.add(new Option(category, category));
      }
    }
    const rows = await requestJson(`/transactions/uncategorized?limit=50&offset=${reviewOffset}`);
    for (const row of rows) {
      const line = document.createElement("div");
      line.className = "review-row";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "review-select";
      checkbox.dataset.transactionId = String(row.id);
      checkbox.setAttribute("aria-label", `Vælg postering fra ${row.merchant}`);
      checkbox.addEventListener("change", updateBulkSelection);
      const label = document.createElement("span");
      label.textContent = `${formatDate(row.date)} · ${row.merchant} · ${row.account_name || ""} · ${formatAmount(row.amount)}`;
      const select = document.createElement("select");
      select.setAttribute("aria-label", "Kategori for " + row.merchant);
      select.add(new Option("Vælg kategori", ""));
      for (const category of sortCategories(categories)) {
        if (!category.startsWith("Ingen kategori")) select.add(new Option(category, category));
      }
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Gem";
      button.disabled = true;
      select.addEventListener("change", () => { button.disabled = !select.value; });
      button.addEventListener("click", async () => {
        button.disabled = true;
        select.disabled = true;
        button.textContent = "Gemmer…";
        reviewProgress.hidden = false;
        reviewStatus.textContent = "Gemmer kategorien i Lakebase…";
        try {
          await requestJson(`/transactions/${row.id}/category?category=${encodeURIComponent(select.value)}`, { method: "PATCH" });
          line.remove();
          updateBulkSelection();
          reviewOffset = Math.max(0, reviewOffset - 1);
          await Promise.all([loadMonth(), loadUpcomingBills(), loadFoodBudget()]);
          const newCount = await loadReviewCount();
          reviewStatus.textContent = "Kategori gemt i Lakebase. Overblikket er opdateret.";
          if (row.merchant && confirm(`Vil du automatisk sætte fremtidige posteringer fra “${row.merchant}” til “${select.value}”?`)) {
            try {
              await requestJson("/category-rules", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pattern: row.merchant, category: select.value }) });
              reviewStatus.textContent = "Kategori gemt, og en regel for fremtidige posteringer blev oprettet.";
              const rulesPanel = document.querySelector("#rules-panel");
              if (rulesPanel.dataset.initialized === "true" && typeof showRules === "function") await showRules();
            } catch (error) {
              reviewStatus.textContent = error.message.includes("status 400")
                ? "Kategorien blev gemt. Der findes allerede en regel for denne modtager."
                : `Kategorien blev gemt, men reglen kunne ikke oprettes. ${error.message}`;
            }
          }
          if (newCount > 0 && reviewList.children.length === 0) await loadReview();
        } catch (error) {
          reviewStatus.textContent = `Kunne ikke gemme kategorien. ${error.message}`;
          button.disabled = false;
          button.textContent = "Gem";
          select.disabled = false;
        } finally {
          reviewProgress.hidden = true;
        }
      });
      line.append(checkbox, label, select, button);
      reviewList.append(line);
    }
    reviewOffset += rows.length;
    reviewNext.hidden = rows.length < 50;
    updateBulkSelection();
    reviewStatus.textContent = reviewList.children.length ? "Vælg og gem kategorier." : "Ingen posteringer afventer kategorisering.";
  } catch (error) {
    reviewStatus.textContent = error.message;
  }
}
document.querySelector("#review-refresh").addEventListener("click", (event) => {
  event.preventDefault();
  event.stopPropagation();
  loadReview();
});
reviewNext.addEventListener("click", () => loadReview(false));
document.querySelector("#review-panel").addEventListener("toggle", function () {
  if (this.open) { this.dataset.initialized = "true"; loadReview(); }
});
