import { describe, expect, it } from "vitest";
import { findArithmeticErrors } from "../arithmeticCheck";
import {
  findGroundingIssues,
  needsLiveSearch,
  preflightNote,
} from "../groundingCheck";

const base = { hasProjectContext: false, searched: false };

describe("missing inputs", () => {
  const eightHours = [
    "Which two factors would you prioritize for a warehouse operating only 8 hours a day?",
  ];

  it("flags a payback with no cost given (the acceptance-test failure)", () => {
    const issues = findGroundingIssues({
      ...base,
      userTexts: eightHours,
      reply:
        "At 8 hours a day you'd save about $1,400/yr, so expect a 5+ years payback.",
    });
    expect(issues.some((i) => /payback/i.test(i))).toBe(true);
  });

  it("flags annual hours inferred from hours/day without operating days", () => {
    const issues = findGroundingIssues({
      ...base,
      userTexts: eightHours,
      reply: "8 hours × 365 = 2,920 hours/year of runtime.",
    });
    expect(issues.some((i) => /operating days/i.test(i))).toBe(true);
  });

  it("allows the day count when it is labelled as an assumption", () => {
    expect(
      findGroundingIssues({
        ...base,
        userTexts: eightHours,
        reply: "Assuming 260 operating days: 8 × 260 = 2,080 hours/year.",
      }),
    ).toEqual([]);
  });

  it("allows annual hours once the user states operating days", () => {
    expect(
      findGroundingIssues({
        ...base,
        userTexts: [...eightHours, "We run 5 days a week, 52 weeks."],
        reply: "8 × 260 = 2,080 hours/year.",
      }),
    ).toEqual([]);
  });

  it("flags a worthwhile verdict without cost", () => {
    const issues = findGroundingIssues({
      ...base,
      userTexts: eightHours,
      reply: "At those hours the retrofit is not worth it.",
    });
    expect(issues.some((i) => /worthwhile/i.test(i))).toBe(true);
  });

  it("accepts the regression answer: per-fixture and 100-fixture savings, no payback", () => {
    const reply = `90 W × 2,000 h × $0.12/kWh ÷ 1,000 = **$21.60** per fixture per year
90 W × 2,500 h × $0.12/kWh ÷ 1,000 = **$27** per fixture per year
For 100 fixtures: $21.60 × 100 = **$2,160** to $27 × 100 = **$2,700** a year.
Payback can't be calculated without the project cost (payback = cost ÷ annual savings).`;
    expect(
      findGroundingIssues({
        ...base,
        userTexts: [
          "90 W reduction, 2,000–2,500 hours a year, $0.12/kWh, 100 fixtures",
        ],
        reply,
      }),
    ).toEqual([]);
    expect(findArithmeticErrors(reply)).toEqual([]);
  });

  it("allows payback when the user gave a cost", () => {
    expect(
      findGroundingIssues({
        ...base,
        userTexts: ["Installed cost is $9,000 total."],
        reply: "$9,000 ÷ $2,700 = 3.3 years payback.",
      }),
    ).toEqual([]);
  });

  it("does not mistake an energy rate for a cost", () => {
    const issues = findGroundingIssues({
      ...base,
      userTexts: ["What's the payback at $0.12/kWh?"],
      reply: "Payback would be about 4 years.",
    });
    expect(issues.some((i) => /payback/i.test(i))).toBe(true);
  });

  it("allows payback with an attached project", () => {
    expect(
      findGroundingIssues({
        ...base,
        hasProjectContext: true,
        userTexts: ["What's the payback?"],
        reply: "Simple payback is 1.43 years.",
      }),
    ).toEqual([]);
  });
});

describe("verified/current claims", () => {
  it("flags 'verified' when no search ran", () => {
    const issues = findGroundingIssues({
      ...base,
      userTexts: ["ComEd incentives?"],
      reply:
        "**Verified ComEd Business Lighting Incentives (Current):** $1.00/W.",
    });
    expect(issues.some((i) => /no search ran/i.test(i))).toBe(true);
  });

  it("allows it when a search did run", () => {
    expect(
      findGroundingIssues({
        ...base,
        searched: true,
        userTexts: ["ComEd incentives?"],
        reply: "Verified on comed.com: …",
      }),
    ).toEqual([]);
  });
});

describe("needsLiveSearch", () => {
  it.each([
    "Search for current ComEd business lighting incentives.",
    "What are the latest ComEd rebates?",
    "What is the 2026 incentive rate per watt?",
    "Link to official sources for this program",
  ])("searches for %s", (q) => expect(needsLiveSearch(q)).toBe(true));

  it.each([
    "What should I consider when comparing LED retrofit options?",
    "Explain how utility incentives usually work",
  ])("does not force a search for %s", (q) =>
    expect(needsLiveSearch(q)).toBe(false));
});

describe("assumed operating days", () => {
  it("flags '8 h/day × ~250 working days/year = ~2,000 hours annually' (acceptance test)", () => {
    const issues = findGroundingIssues({
      ...base,
      userTexts: ["A warehouse operating only 8 hours a day"],
      reply:
        "A fixture operating 8 h/day × ~250 working days/year = ~2,000 hours annually.",
    });
    expect(issues.some((i) => /operating days/i.test(i))).toBe(true);
  });
});

describe("passed deadlines", () => {
  it("flags a deadline before today presented as current", () => {
    const issues = findGroundingIssues({
      ...base,
      searched: true,
      today: "2026-10-21",
      userTexts: ["current ComEd incentives"],
      reply:
        "New pre-applications must be submitted by March 31, 2026 or while funds are available.",
    });
    expect(issues.some((i) => /March 31, 2026/.test(i))).toBe(true);
  });

  it("accepts it once labelled as passed, and ignores future dates", () => {
    const opts = {
      ...base,
      searched: true,
      today: "2026-10-21",
      userTexts: ["x"],
    };
    expect(
      findGroundingIssues({
        ...opts,
        reply: "The deadline was March 31, 2026, which has passed.",
      }),
    ).toEqual([]);
    expect(
      findGroundingIssues({ ...opts, reply: "Apply by December 31, 2026." }),
    ).toEqual([]);
  });
});

describe("range and invented-cost paybacks (acceptance regression)", () => {
  const userTexts = [
    "Each fixture has a 90 W reduction. They run 2,000–2,500 hours a year at $0.12/kWh. What are the annual savings per fixture and for 100 fixtures, and what's the payback?",
  ];
  it("flags collapsing the hours range to a midpoint", () => {
    const issues = findGroundingIssues({
      ...base,
      userTexts,
      reply:
        "Using the midpoint of 2,000–2,500, that's 2,250 hours: $24.30 per fixture.",
    });
    expect(issues.some((i) => /range/i.test(i))).toBe(true);
  });
  it("flags an unlabelled payback built on a cost nobody gave", () => {
    const issues = findGroundingIssues({
      ...base,
      userTexts,
      reply:
        "Payback (years) = installed cost ÷ $24.30\nFor example:\nAt $150/fixture → 6.2 years",
    });
    expect(issues.some((i) => /payback/i.test(i))).toBe(true);
  });
  it("allows a generic threshold and a lifetime", () => {
    expect(
      findGroundingIssues({
        ...base,
        userTexts: ["A warehouse operating only 8 hours a day"],
        reply:
          "If payback stretches beyond 5–7 years, the business case weakens.\nOver a 10-year life that is 20,000 hours.",
      }),
    ).toEqual([]);
  });
});

it("flags 'energy savings alone won't justify a retrofit' without cost", () => {
  const issues = findGroundingIssues({
    ...base,
    userTexts: ["A warehouse operating only 8 hours a day"],
    reply:
      "That's modest usage, so energy savings alone won't justify a retrofit quickly.",
  });
  expect(issues.some((i) => /worthwhile/i.test(i))).toBe(true);
});

describe("preflightNote", () => {
  it("names missing operating days and cost before the reply", () => {
    const n = preflightNote(
      ["A warehouse operating only 8 hours a day"],
      false,
    );
    expect(n).toMatch(/days per year/);
    expect(n).toMatch(/No project or installation cost/);
  });
  it("is empty once days and cost are known", () => {
    expect(
      preflightNote(
        ["8 hours a day, 5 days a week. Installed cost is $9,000."],
        false,
      ),
    ).toBe("");
  });
  it("does not ask for cost when a project is attached", () => {
    expect(preflightNote(["What's the payback?"], true)).toBe("");
  });
});

it("allows a clearly labelled what-if payback, and still flags an unlabelled one", () => {
  const issues = findGroundingIssues({
    ...base,
    userTexts: [
      "90 W reduction, 2,000–2,500 hours a year, $0.12/kWh, 100 fixtures. Payback?",
    ],
    reply:
      "For example:\nIf the retrofit costs $5,000 total, payback = $5,000 ÷ $2,160 to $2,700 = 1.9–2.3 years",
  });
  expect(issues).toEqual([]);
  expect(
    findGroundingIssues({
      ...base,
      userTexts: ["warehouse, 8 hours a day"],
      reply: "Expect a 5+ years payback at these hours.",
    }).some((i) => /payback/i.test(i)),
  ).toBe(true);
});
