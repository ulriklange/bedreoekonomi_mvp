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
const billsSort = document.querySelector("#bills-sort");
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

function renderCategories(categories, isForecast = false) {
  currentCategoryData = categories;
  currentIsForecast = isForecast;
  categoryList.replaceChildren();
  const budgetEmpty = document.querySelector("#budget-empty");
  const categoryEmpty = document.querySelector("#empty-categories");
  const hint = document.querySelector(".category-hint");
  document.querySelector("#categories-heading").textContent =
    categoryViewMode === "budget" ? "Budget pr. kategori" : "Forbrug pr. kategori";
  budgetEmpty.hidden = categoryViewMode !== "budget";
  hint.textContent = categoryViewMode === "budget"
    ? "Budgettal kommer senere"
    : "Tryk på en kategori for detaljer";
  if (categoryViewMode === "budget") {
    categoryEmpty.hidden = true;
    return;
  }

  const visibleCategories = [...categories]
    .filter((category) => Number(category.expense_total) > 0)
    .sort((a, b) => Number(b.expense_total) - Number(a.expense_total));
  const largestExpense = Math.max(1, ...visibleCategories.map((item) => Number(item.expense_total)));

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

    const track = document.createElement("span");
    track.className = "bar-track";
    track.setAttribute("aria-label", `Forbrug i ${category.main_category}`);
    const fill = document.createElement("span");
    fill.className = "bar-fill";
    fill.style.width = `${Math.max(2, (Number(category.expense_total) / largestExpense) * 100)}%`;
    track.append(fill);
    group.append(track);
    group.addEventListener("click", () => openCategoryPage(category, isForecast, true));
    categoryList.append(group);
  }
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

async function openCategoryPage(category, isForecast = false, pushHistory = false) {
  activeDetailCategory = category;
  activeDetailForecast = isForecast;
  activeDetailFilter = "";
  if (pushHistory) history.pushState({ category: category.main_category }, "", `#kategori/${encodeURIComponent(category.main_category)}`);
  dashboardContent.hidden = true;
  categoryDetailView.hidden = false;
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
  options.forEach((categoryName, index) => {
    const button = document.createElement("button");
    button.type = "button"; button.dataset.category = categoryName;
    button.textContent = index === 0 ? "Alle" : categoryName;
    button.setAttribute("aria-pressed", String(index === 0));
    button.addEventListener("click", () => setDetailFilter(categoryName));
    filters.append(button);
  });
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

function setCategoryView(mode) {
  categoryViewMode = mode;
  const spendingButton = document.querySelector("#view-spending");
  const budgetButton = document.querySelector("#view-budget");
  spendingButton.setAttribute("aria-pressed", String(mode === "spending"));
  budgetButton.setAttribute("aria-pressed", String(mode === "budget"));
  renderCategories(currentCategoryData, currentIsForecast);
}

function renderUpcomingBills() {
  billsList.replaceChildren();
  emptyBills.hidden = upcomingBills.length > 0;
  const sortedBills = [...upcomingBills].sort((a, b) => {
    if (billsSort.value === "category") {
      return a.category.localeCompare(b.category, "da")
        || a.expected_date.localeCompare(b.expected_date);
    }
    return a.expected_date.localeCompare(b.expected_date)
      || a.category.localeCompare(b.category, "da");
  });

  for (const bill of sortedBills) {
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
    appendText(evidence, "summary", "", `Grundlag: ${bill.occurrences} betalinger`);
    const sampleList = document.createElement("ul");
    for (const sample of bill.recent_occurrences) {
      appendText(sampleList, "li", "", `${formatDate(sample.date)} · ${formatAmount(sample.amount)}`);
    }
    evidence.append(sampleList);
    row.append(evidence);
    billsList.append(row);
  }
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

  const finalDay = new Date(selectedYear, selectedMonth, 0).getDate();
  const billsDueThisMonth = upcomingBills
    .filter((bill) => bill.expected_date.startsWith(monthPicker.value))
    .reduce((total, bill) => total + Number(bill.estimated_amount), 0);
  const available = Number(currentSummary.net_total) - billsDueThisMonth;
  const amountElement = document.querySelector("#available-total");
  amountElement.textContent = formatAmount(available);
  amountElement.classList.toggle("negative", available < 0);
  amountElement.classList.toggle("positive", available >= 0);
  card.hidden = false;
  card.querySelector(".card-footnote").textContent =
    `Efter faste betalinger til og med ${finalDay}.`;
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
      transactionDialogList.append(row);
    }
  } catch (error) {
    transactionDialogStatus.textContent = `Kunne ikke hente posteringerne. ${error.message}`;
  }
}

function openUpcomingPayments() {
  const [year, month] = monthPicker.value.split("-").map(Number);
  showTransactionDialog("Kommende faste betalinger", formatMonth(year, month), "");
  const payments = upcomingBills.filter((bill) => bill.expected_date.startsWith(monthPicker.value));
  transactionDialogStatus.textContent = payments.length
    ? `${payments.length} forventede betalinger · ${formatAmount(payments.reduce((sum, bill) => sum + Number(bill.estimated_amount), 0))}`
    : "Ingen forventede faste betalinger i denne måned.";
  for (const payment of payments) {
    const row = document.createElement("article");
    row.className = "transaction-row";
    const details = document.createElement("div");
    details.className = "transaction-details";
    appendText(details, "span", "transaction-merchant", payment.merchant);
    appendText(details, "span", "transaction-meta",
      `${formatDate(payment.expected_date)} · ${payment.account_name || "Konto ikke angivet"} · ${payment.category}`);
    row.append(details);
    appendText(row, "span", "transaction-amount negative", `−${formatAmount(payment.estimated_amount)}`);
    transactionDialogList.append(row);
  }
}

async function loadUpcomingBills() {
  const billsError = document.querySelector("#bills-error");
  const billsTotal = document.querySelector("#bills-total");
  billsError.hidden = true;
  try {
    const result = await requestJson("/forecast/upcoming-bills");
    upcomingBills = result.bills;
    upcomingBillsLoaded = true;
    billsTotal.textContent = `Ca. ${formatAmount(result.estimated_total)}`;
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

async function loadMonth() {
  const [year, month] = monthPicker.value.split("-").map(Number);
  if (!year || !month) return;
  document.querySelector("#selected-month").textContent = formatMonth(year, month);

  loadingMessage.hidden = false;
  errorMessage.hidden = true;
  dashboardContent.hidden = true;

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
    document.querySelector("#transaction-count").textContent = isForecast
      ? `Prognose · ${result.months_used} måneders historik`
      : `${summary.transaction_count} posteringer`;
    document.querySelector("#report-period").textContent = isForecast
      ? `Prognose · ${result.months_used} mdr. historik`
      : formatMonth(year, month);
    document.querySelector("#categories-heading").textContent = isForecast
      ? "Prognose pr. kategori"
      : "Forbrug pr. kategori";
    renderAvailableAmount();

    renderCategories(summary.main_categories || [], isForecast);
    if (location.hash.startsWith("#kategori/")) showCategoryFromHash();

    const excludedCount = isForecast ? 0 : summary.excluded_from_budget?.transaction_count || 0;
    const excludedNote = document.querySelector("#excluded-note");
    excludedNote.hidden = excludedCount === 0;
    excludedNote.textContent = excludedCount
      ? `${excludedCount} posteringer uden for budgettet er udeladt fra totalerne.`
      : "";

    loadingMessage.hidden = true;
    dashboardContent.hidden = false;
  } catch (error) {
    loadingMessage.hidden = true;
    errorMessage.textContent = `Kunne ikke hente månedens økonomi. ${error.message}`;
    errorMessage.hidden = false;
  }
}

const today = new Date();
monthPicker.value = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}`;
monthPicker.addEventListener("change", loadMonth);
bankSyncButton.addEventListener("click", async () => {
  bankSyncButton.disabled = true;
  bankSyncStatus.textContent = "Henter posteringer fra netbanken…";
  try {
    const result = await requestJson("/bank/sync", { method: "POST" });
    bankSyncStatus.textContent = `Færdig: ${result.inserted} nye, ${result.known} allerede hentet` +
      (result.review ? `, ${result.review} mulige dubletter til manuel kontrol.` : ".");
    await Promise.all([loadMonth(), loadUpcomingBills()]);
    if (typeof loadReviewCount === "function") await loadReviewCount();
    if (reviewPanel?.open) await loadReview();
  } catch (error) {
    bankSyncStatus.textContent = `Kunne ikke hente posteringer. ${error.message}`;
  } finally {
    bankSyncButton.disabled = false;
  }
});
billsSort.addEventListener("change", renderUpcomingBills);
document.querySelector("#view-spending").addEventListener("click", () => setCategoryView("spending"));
document.querySelector("#view-budget").addEventListener("click", () => setCategoryView("budget"));
document.querySelectorAll("[data-transaction-kind]").forEach((card) => {
  card.addEventListener("click", () => openMonthTransactions(card.dataset.transactionKind));
});
document.querySelector("#available-card").addEventListener("click", openUpcomingPayments);
document.querySelector("#transactions-dialog-close").addEventListener("click", () => transactionsDialog.close());
transactionsDialog.addEventListener("click", (event) => {
  if (event.target === transactionsDialog) transactionsDialog.close();
});
loadMonth();
loadUpcomingBills();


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
    await Promise.all([loadMonth(), loadUpcomingBills(), loadReview()]);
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
          await Promise.all([loadMonth(), loadUpcomingBills()]);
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
loadReviewCount();
