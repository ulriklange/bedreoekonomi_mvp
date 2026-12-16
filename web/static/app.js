const monthPicker = document.querySelector("#month-picker");
const loadingMessage = document.querySelector("#loading-message");
const errorMessage = document.querySelector("#error-message");
const dashboardContent = document.querySelector("#dashboard-content");
const categoryList = document.querySelector("#category-list");
const emptyCategories = document.querySelector("#empty-categories");
const billsList = document.querySelector("#bills-list");
const emptyBills = document.querySelector("#empty-bills");
const billsSort = document.querySelector("#bills-sort");
let upcomingBills = [];
let upcomingBillsLoaded = false;
let currentSummary = null;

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
  categoryList.replaceChildren();
  const visibleCategories = [...categories]
    .filter((category) => Number(category.expense_total) > 0)
    .sort((a, b) => Number(b.expense_total) - Number(a.expense_total));
  const largestExpense = Math.max(1, ...visibleCategories.map((item) => Number(item.expense_total)));

  emptyCategories.hidden = visibleCategories.length > 0;
  for (const category of visibleCategories) {
    const row = document.createElement("article");
    row.className = "category-row";
    const topLine = document.createElement("div");
    topLine.className = "category-topline";
    appendText(topLine, "span", "category-name", category.main_category);
    appendText(topLine, "span", "category-amount", formatAmount(category.expense_total));
    row.append(topLine);

    appendText(
      row,
      "p",
      "category-meta",
      isForecast
        ? `Estimerede indtægter ${formatAmount(category.income_total)}`
        : `${category.transaction_count} posteringer · indtægter ${formatAmount(category.income_total)}`,
    );

    const track = document.createElement("div");
    track.className = "bar-track";
    track.setAttribute("aria-label", `Udgifter i ${category.main_category}`);
    const fill = document.createElement("div");
    fill.className = "bar-fill";
    fill.style.width = `${Math.max(2, (Number(category.expense_total) / largestExpense) * 100)}%`;
    track.append(fill);
    row.append(track);

    if (category.subcategories?.length) {
      const subcategoryList = document.createElement("div");
      subcategoryList.className = "subcategory-list";
      const sortedSubcategories = [...category.subcategories].sort(
        (a, b) => Number(b.expense_total) - Number(a.expense_total),
      );
      for (const subcategory of sortedSubcategories) {
        const subcategoryRow = document.createElement("div");
        subcategoryRow.className = "subcategory";
        appendText(subcategoryRow, "span", "", subcategory.category);
        appendText(subcategoryRow, "span", "", formatAmount(subcategory.expense_total));
        subcategoryList.append(subcategoryRow);
      }
      row.append(subcategoryList);
    }

    categoryList.append(row);
  }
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
    `Efter forventede faste betalinger resten af måneden (til og med ${finalDay}.).`;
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
    const forecastMonthName = new Intl.DateTimeFormat("da-DK", { month: "long" })
      .format(new Date(year, month - 1, 1));
    const expenseFootnote = isForecast
      ? result.expense_seasonal
        ? `Gennemsnit fra samme måned i ${result.expense_months_used} tidligere år`
        : `Gennemsnit fra ${result.expense_months_used} historiske måneder (ingen tidligere ${forecastMonthName})`
      : "Registreret i den valgte måned";
    const incomeFootnote = isForecast
      ? result.income_seasonal
        ? `Gennemsnit fra samme måned i ${result.income_months_used} tidligere år`
        : `Gennemsnit fra ${result.income_months_used} historiske måneder (første måned udeladt)`
      : (Number(summary.excluded_from_budget?.income_total || 0) > 0
        ? `Derudover ${formatAmount(summary.excluded_from_budget.income_total)} i indbetalinger uden for budgettet. Gennemgå kategorier.`
        : "Registreret i den valgte måned");
    document.querySelector("#income-label").textContent = isForecast ? "Prognose indtægter" : "Indtægter";
    document.querySelector("#expense-label").textContent = isForecast ? "Prognose udgifter" : "Udgifter";
    document.querySelector("#net-label").textContent = isForecast ? "Prognose netto" : "Netto";
    document.querySelector(".expense-card .card-footnote").textContent = expenseFootnote;
    document.querySelector(".income-card .card-footnote").textContent = incomeFootnote;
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
      ? `Prognose · ${formatMonth(year, month)}`
      : `${summary.transaction_count} posteringer · ${formatMonth(year, month)}`;
    document.querySelector("#report-period").textContent = isForecast
      ? `Prognose · ${result.months_used} mdr. historik`
      : formatMonth(year, month);
    document.querySelector("#categories-heading").textContent = isForecast
      ? "Prognose pr. kategori"
      : "Forbrug pr. kategori";
    renderAvailableAmount();

    renderCategories(summary.main_categories || [], isForecast);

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
billsSort.addEventListener("change", renderUpcomingBills);
loadMonth();
loadUpcomingBills();


let reviewOffset = 0;
const reviewList = document.querySelector("#review-list");
const reviewStatus = document.querySelector("#review-status");
const reviewNext = document.querySelector("#review-next");
async function loadReview(reset = true) {
  if (reset) {
    reviewOffset = 0;
    reviewList.replaceChildren();
  }
  reviewStatus.textContent = "Henter posteringer…";
  reviewNext.hidden = true;
  try {
    const categories = await requestJson("/categories");
    const rows = await requestJson(`/transactions/uncategorized?limit=50&offset=${reviewOffset}`);
    for (const row of rows) {
      const line = document.createElement("div");
      line.className = "review-row";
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
        try {
          await requestJson(`/transactions/${row.id}/category?category=${encodeURIComponent(select.value)}`, { method: "PATCH" });
          line.remove();
          reviewOffset = Math.max(0, reviewOffset - 1);
          loadMonth();
          loadUpcomingBills();
          reviewStatus.textContent = "Kategori gemt.";
        } catch (error) {
          reviewStatus.textContent = error.message;
          button.disabled = false;
        }
      });
      line.append(label, select, button);
      reviewList.append(line);
    }
    reviewOffset += rows.length;
    reviewNext.hidden = rows.length < 50;
    reviewStatus.textContent = reviewList.children.length ? "Vælg og gem kategorier." : "Ingen posteringer afventer kategorisering.";
  } catch (error) {
    reviewStatus.textContent = error.message;
  }
}
document.querySelector("#review-refresh").addEventListener("click", () => loadReview());
reviewNext.addEventListener("click", () => loadReview(false));
document.querySelector("#review-panel").addEventListener("toggle", function () {
  if (this.open && !this.dataset.initialized) {
    this.dataset.initialized = "true";
    loadReview();
  }
});
