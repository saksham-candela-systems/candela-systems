# Proposal: record what happened to a quote

**For:** Todd
**Ships with:** the Manager View (`/manager`)
**Size:** three columns, one control on the quote page

> **Status: approved by Todd, and built.** The three columns, the control
> beside Send and every Manager View figure described below now exist. Two
> things changed between proposing and building, both deliberate:
>
> 1. **The Lost dialog offers a short reason list as well as free text.**
>    The proposal argued for free text alone. That is right for capturing
>    the truth and wrong for counting it — "why do we lose" cannot be
>    answered by a column nothing can group. So Lost offers five reasons
>    *and* still takes free text, anything typed instead lands in an
>    "Other" bucket, and that bucket's actual words are shown in the
>    chart's table view. The list stays provisional exactly as argued:
>    read Other after a quarter and promote whatever keeps appearing.
> 2. **"Sent with no outcome recorded" became its own tile**, not a
>    footnote. It is the thing that keeps every other outcome figure
>    honest, and a number that lives in a corner does not change anybody's
>    habits.

---

## The gap

The Manager View is live and it answers the first question well: what is the
team working on, what is stuck, and what is it worth. Open pipeline, who is
carrying it, how long a job takes to get out of the door, what is expiring
this fortnight, and six quality checks that find money.

It cannot answer the second question, and it never will as things stand.

A quote's status runs `draft → flagged → sent` and stops. Nothing in the
system records whether the customer said yes, said no, or went quiet. The
moment a quote is sent it leaves our data, and everything that happens next —
the part the business actually lives on — happens in somebody's inbox.

So the page can show throughput and it cannot show:

- **hit rate** — what proportion of what we quote we win
- **won value** — the number that turns a pipeline figure into a forecast
- **why we lose** — priced too high, too slow, lost to a named competitor,
  the customer's project died
- **time from sent to decision** — how long a customer sits on a price

Those are the questions a director asks second, about ninety seconds after
being shown the pipeline. I have deliberately not faked any of them. There is
no way to infer a win from what we store: a quote that was accepted and a
quote that was ignored look identical in the database, forever.

## What I propose

Three columns on `quotes`:

| Column | Type | Meaning |
|---|---|---|
| `outcome` | `won` \| `lost` \| `no_decision` | What the customer did. Null until somebody says. |
| `outcome_reason` | free text | Why, in the estimator's own words. Optional. |
| `decided_at` | timestamp | When we found out. |

`outcome_reason` is free text on purpose, at least to begin with. A fixed list
of reasons written by us would be a guess at your sales vocabulary, and the
wrong list produces worse data than no list — people pick the nearest option
and the real reason goes unrecorded. Let the words accumulate for a quarter,
read what people actually type, and turn the common ones into buttons then.
(This is the same reasoning as the estimator names on the Manager View: the
system shows you that three spellings were merged rather than pretending the
data is tidy.)

`no_decision` is a real outcome, not a missing one. "The customer went quiet"
is the single most common thing that happens to a quote, and a system that
only offers won/lost forces people to record it as a loss — which makes the
loss reasons useless.

## Where it gets set

One control on the quote page, next to **Send**. Before a quote is sent it is
disabled with a note saying why. After it is sent it reads "No decision yet"
and opens a small dialog: the three options, an optional reason, and a date
that defaults to today.

Deliberately **not** on the Manager View. That page reads; it does not write.
Recording an outcome is a judgement about one customer's one job, made by the
person who spoke to them, and it belongs on that job's page — the same rule
that keeps approving out of the Manager View.

It should also be **skippable and re-openable**. An outcome nobody has entered
must never block anything, and a quote marked lost that comes back six weeks
later has to be changeable.

## What the Manager View gains, immediately

With those three columns, and no other work:

1. **A win-rate tile** — decided quotes won, as a percentage, with the count
   so nobody reads 100% off a sample of one.
2. **Won and lost value by estimator** — a second measure on the existing
   estimator table, and a grouped bar beside the open-value one. Note this is
   the point at which the estimator identity work pays for itself twice: the
   same key groups the pipeline and the results.
3. **Median days from sent to decision** — a second line on the same chart as
   days-to-send, or more likely its own chart beside it, since it is a
   different measure.
4. **Loss reasons** — a simple frequency table, which is the thing that
   actually changes how you price.

Every one of those is an aggregate over columns that would already exist. No
new pricing path, no new identity rule.

## What it costs

- One migration, three nullable columns. Nothing existing moves; every quote
  today reads as "no outcome recorded", which is true.
- One dialog on the quote page and one button next to Send.
- Roughly a day of aggregation work on the Manager View afterwards.

## The honest caveat

This only works if the outcome actually gets entered. Three columns do not
create a habit. The two things that make it likely are that it takes one
click from the page the estimator is already on when they hear the news, and
that the Manager View shows a count of **quotes sent with no outcome
recorded** — so the gap is visible to you rather than invisible to everyone.

I would add that count in the same change. Without it, in six months the
win-rate tile will be computed over the third of quotes somebody remembered
to mark, and it will be confidently wrong — which is worse than the tile not
existing, and is exactly why I have not built it on guesswork now.
