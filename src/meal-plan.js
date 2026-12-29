const HOME = "https://mealplans.unt.edu";

// Runs in the page.
function readAccounts() {
  const text = (element) => {
    if (!element) return "";
    const copy = element.cloneNode(true);
    // The amount cell also holds a hidden running balance.
    copy.querySelectorAll(".sr-only, div").forEach((child) => child.remove());
    return copy.textContent.replace(/\s+/g, " ").trim();
  };
  const amount = (value) => {
    if (/unlimited/i.test(value)) return "Unlimited";
    const match = /-?\$?[\d,]+(\.\d+)?/.exec(value);
    return match ? Number(match[0].replace(/[$,]/g, "")) : null;
  };

  const accounts = [];
  let current = null;
  for (const element of document.querySelectorAll("h3.table-heading, table")) {
    if (element.matches("h3")) {
      current = { name: text(element), balance: null, transactions: [], filled: false };
      accounts.push(current);
      continue;
    }
    if (!current || current.filled) continue;
    current.filled = true;
    for (const row of element.querySelectorAll("tbody tr")) {
      const description = text(row.querySelector(".jsa_desc"));
      const value = amount(text(row.querySelector(".jsa_amount")));
      if (/^current balance$/i.test(description)) current.balance = value;
      else if (description) {
        current.transactions.push({ when: text(row.querySelector(".jsa_month")), description, amount: value });
      }
    }
  }
  return accounts.map(({ filled, ...account }) => account);
}

export const mealPlan = {
  name: "the UNT meal plan site",
  url: `${HOME}/login.php?cid=338`,
  createReader: () => async (page) => {
    const url = new URL(page.url());
    if (url.origin !== HOME || url.pathname !== "/index.php") return null;
    await page.waitForLoadState("load");
    const accounts = await page.evaluate(readAccounts);
    return accounts.length ? accounts : null;
  },
};
