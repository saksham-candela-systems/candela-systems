import { chromium } from "/root/.npm/_npx/9833c18b2d85bc59/node_modules/playwright-core/index.mjs";

const BASE = "http://localhost:5173";
const OUT = "/root/app/.qa-tmp";
const REQ =
  "make me a one page quick proposal to retrofit and upgrade 100 light fixtures from fluorescent to LED lamps and drivers, material cost per fixture is $30, labor is $50 and misc. materials/recycling is $5 per fixture. Customer name is CBRE, location is Harold Washington Library in Chicago. Let me know what other information you need to develop this price and quote";
const log = (...a) => console.log(...a);
const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok });
  log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` — ${extra}` : ""}`);
};

const browser = await chromium.launch({
  executablePath: "/opt/google/chrome/chrome",
  chromiumSandbox: false,
  args: ["--no-sandbox"],
});
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
await ctx.addCookies([{ name: "ais-auth-cookie", value: "qa-quickquote-session-token", url: BASE }]);

// A real photo-like PNG of a hand-written takeoff, rendered by Chrome.
const art = await ctx.newPage();
await art.setContent(`<html><body style="font-family: 'Comic Sans MS', cursive; background:#fdfcf5; padding:30px; width:760px">
<h2>Site takeoff — Harold Washington Library, Chicago</h2>
<p>Customer: CBRE</p>
<table border="1" cellpadding="8" style="border-collapse:collapse;font-size:20px">
<tr><th>Existing fixture</th><th>Replacement</th><th>Qty</th><th>Material / fixture</th><th>Labor / fixture</th></tr>
<tr><td>fluorescent</td><td>LED lamps and drivers</td><td>120</td><td>$30</td><td>$50</td></tr>
</table>
<p style="font-size:20px">Lift rental: $450 lump sum</p>
</body></html>`);
await art.locator("body").screenshot({ path: `${OUT}/takeoff.png` });
await art.close();

const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
log("url:", page.url());
await page.getByRole("button", { name: /Quick Quote/ }).first().click();
const dialog = page.getByRole("dialog");
await dialog.waitFor();
check("upload control on the request screen", await dialog.getByRole("button", { name: "Upload photo / scan" }).isVisible());

await dialog.getByLabel("Describe the job").fill(REQ);
await dialog.getByRole("button", { name: "Extract requirements" }).click();
await dialog.locator("#qq-customer").waitFor({ timeout: 120000 });
await page.waitForTimeout(1500);

log("DIALOG AFTER EXTRACT:\n" + (await dialog.innerText()).slice(0, 1500));
const val = (label) => dialog.getByLabel(label, { exact: true }).inputValue();
check("customer CBRE", (await dialog.locator("#qq-customer").inputValue()) === "CBRE");
check("location", /Harold Washington Library/.test(await dialog.locator("#qq-location").inputValue()), await dialog.locator("#qq-location").inputValue());
check("project name left missing", (await dialog.locator("#qq-projectName").inputValue()) === "");
check("project name suggestion offered", await dialog.getByRole("button", { name: "Use suggestion" }).isVisible());
const lineCount = await dialog.getByLabel(/^Line \d+ quantity$/).count();
check("one fixture line", lineCount === 1, `lines=${lineCount}`);
check("qty 100", (await val("Line 1 quantity")) === "100");
check("material 30", (await val("Material cost amount")) === "30");
check("material unit per fixture", (await val("Material cost unit")) === "per_fixture");
check("labor 50", (await val("Labor cost amount")) === "50");
check("labor unit not guessed", ["unknown", ""].includes(await val("Labor cost unit")), await val("Labor cost unit"));
const labQ = await dialog.getByText(/labor cost of \$50.*per fixture, per hour, or a total/i).count();
check("focused labor question", labQ >= 1);
check("one additional cost", (await dialog.getByLabel(/^Additional cost \d+ description$/).count()) === 1);
check("additional cost description", /misc\. materials\/recycling/i.test(await val("Additional cost 1 description")), await val("Additional cost 1 description"));
check("additional cost $5 per fixture", (await val("Additional cost 1 amount")) === "5" && (await val("Additional cost 1 basis")) === "per_fixture");
check("additional cost total $500", (await dialog.getByTestId("qq-cost-total-0").innerText()).includes("$500.00"));
check("one-page preserved", await dialog.getByText("One-page proposal").first().isVisible());
await page.screenshot({ path: `${OUT}/01-review.png`, fullPage: true });

// Answer the labor question.
await dialog.locator("#qq-clarify").fill("Labor is $50 per fixture");
await dialog.getByRole("button", { name: "Update" }).click();
await page
  .waitForFunction(() => document.querySelector('[aria-label="Labor cost unit"]')?.value === "per_fixture", null, { timeout: 120000 })
  .catch(() => {});
check("labor now per fixture", (await val("Labor cost unit")) === "per_fixture");
check(
  "other values preserved",
  (await val("Line 1 quantity")) === "100" &&
    (await val("Additional cost 1 amount")) === "5" &&
    (await dialog.locator("#qq-customer").inputValue()) === "CBRE",
);

// Explicit zero markup and tax, no incentives.
await dialog.locator("#qq-clarify").fill("Zero markup, no tax, no incentives");
await dialog.getByRole("button", { name: "Update" }).click();
await page.waitForFunction(() => document.querySelector("#qq-markup")?.value === "0", null, { timeout: 120000 }).catch(() => {});
await page.waitForTimeout(800);
check("markup 0 from the user", (await dialog.locator("#qq-markup").inputValue()) === "0");
check("tax 0 from the user", (await dialog.locator("#qq-tax").inputValue()) === "0");
if (await dialog.getByRole("button", { name: "Use suggestion" }).isVisible().catch(() => false))
  await dialog.getByRole("button", { name: "Use suggestion" }).click();
await page.waitForTimeout(500);
const summary = await dialog.getByTestId("qq-price-summary").innerText().catch(() => "");
log(`SUMMARY:\n${summary}`);
check("base: material $3,000", summary.includes("$3,000.00"));
check("base: labor $5,000", summary.includes("$5,000.00"));
check("base: misc $500", summary.includes("$500.00"));
check("proposal total $8,500", (await dialog.getByTestId("qq-proposal-total").innerText().catch(() => "")) === "$8,500.00");
check("additional-cost pricing disclosure shown", await dialog.getByTestId("qq-extra-pricing").isVisible());

// Upload a real photo in the review screen.
const [chooser] = await Promise.all([
  page.waitForEvent("filechooser"),
  dialog.getByRole("button", { name: "Upload photo / scan" }).click(),
]);
await chooser.setFiles(`${OUT}/takeoff.png`);
const outcome = await Promise.race([
  dialog.getByRole("button", { name: "Hide review" }).waitFor({ timeout: 150000 }).then(() => "review"),
  dialog.getByText("Couldn't read").first().waitFor({ timeout: 150000 }).then(() => "failed"),
  dialog.getByText(/couldn't be uploaded|storage isn't set up|couldn't be saved/i).first().waitFor({ timeout: 150000 }).then(() => "upload-error"),
]).catch(() => "timeout");
log("upload outcome:", outcome);
log(`PANEL:\n${await dialog.getByTestId("qq-upload-panel").innerText()}`);
check("upload + live scan reached review", outcome === "review");
let costsAfter = null;
if (outcome === "review") {
  const review = await dialog.getByTestId("qq-upload-review").innerText();
  log(`REVIEW:\n${review}`);
  await page.screenshot({ path: `${OUT}/02-upload-review.png`, fullPage: true });
  check("qty conflict shown (document 120 vs 100)", /Qty/.test(review) && /Keep current: 100/.test(review));
  await dialog.getByRole("button", { name: "Apply to Quick Quote" }).click();
  await page.waitForTimeout(1000);
  check("qty kept at 100 (default keep)", (await val("Line 1 quantity")) === "100");
  check("still one fixture line", (await dialog.getByLabel(/^Line \d+ quantity$/).count()) === 1);
  costsAfter = await dialog.getByLabel(/^Additional cost \d+ description$/).count();
  check("document's lift rental added as an additional cost", costsAfter === 2, `costs=${costsAfter}`);
  check("from-upload provenance shown", (await dialog.getByText(/From upload/).count()) > 0);
  await dialog.getByRole("button", { name: "Review again" }).click();
  await dialog.getByRole("button", { name: "Apply to Quick Quote" }).click();
  await page.waitForTimeout(1000);
  check(
    "re-applying the same document does not duplicate",
    (await dialog.getByLabel(/^Additional cost \d+ description$/).count()) === costsAfter &&
      (await dialog.getByLabel(/^Line \d+ quantity$/).count()) === 1,
  );
  await dialog.getByRole("button", { name: "Read again" }).click();
  await dialog.getByRole("button", { name: "Hide review" }).waitFor({ timeout: 150000 }).catch(() => {});
  if (await dialog.getByRole("button", { name: "Apply to Quick Quote" }).isVisible().catch(() => false)) {
    await dialog.getByRole("button", { name: "Apply to Quick Quote" }).click();
    await page.waitForTimeout(1000);
  }
  check(
    "reprocessing the document does not duplicate",
    (await dialog.getByLabel(/^Additional cost \d+ description$/).count()) === costsAfter &&
      (await dialog.getByLabel(/^Line \d+ quantity$/).count()) === 1,
  );
}
const totalBeforeSave = await dialog.getByTestId("qq-proposal-total").innerText().catch(() => "n/a");
log("total after upload:", totalBeforeSave);

// Save and reopen.
const saveBtn = dialog.getByRole("button", { name: /Save changes|Save Quick Quote draft/ });
if (await saveBtn.isEnabled()) await saveBtn.click();
await page.waitForTimeout(3000);
await dialog.getByRole("button", { name: "Close" }).last().click();
await page.waitForTimeout(1000);
await page.reload({ waitUntil: "networkidle" });
const qqCard = page.locator("div").filter({ has: page.getByText("Quick Quote drafts", { exact: true }) }).last();
await qqCard.getByRole("button", { name: "Continue" }).first().click();
await dialog.waitFor();
await dialog.locator("#qq-customer").waitFor({ timeout: 30000 });
await page.waitForTimeout(1500);
check("reopened: attachment listed", (await dialog.getByText("takeoff.png").count()) > 0);
check("reopened: misc cost kept", /misc\. materials\/recycling/i.test(await val("Additional cost 1 description")));
check("reopened: labor per fixture kept", (await val("Labor cost unit")) === "per_fixture");
check("reopened: same total", (await dialog.getByTestId("qq-proposal-total").innerText().catch(() => "")) === totalBeforeSave, totalBeforeSave);
check("Generate button still requires a click (no project created yet)", await dialog.getByRole("button", { name: "Generate draft proposal" }).isVisible());
await page.screenshot({ path: `${OUT}/03-reopened.png`, fullPage: true });
log("page errors:", errors);
log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
await browser.close();
