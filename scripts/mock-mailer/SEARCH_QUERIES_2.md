# Email Search — test set #2 (fresh, non-overlapping with SEARCH_QUERIES.md)

A second, independent battery so re-testing isn't biased by facts already asked. Every question
targets a **different field / deal / angle** than set #1 but is answerable from the seeded inbox.
Dates are relative to your seed anchor (`+Nd`/`−Nd`); amounts/names are exact.

> **Avoid contamination when you run this:** Maria caches recent research for ~45 min and dedupes
> repeat asks, so test in a **fresh chat** (or wait out the window) and don't re-ask a question
> back-to-back — otherwise a cached answer, not a fresh search, is what you're grading.

Deals: 123 Main St (Johnson, buyer) · 456 Oak Ave (Hail, listing) · 45 Elm St (Nguyen, buyer) ·
312 Maple St (Bauer, listing) · 789 Birch Ln (Kim, buyer, AS-IS) · 900 Pine St (Reynolds, buyer —
TERMINATED) · 210 Cedar Ave (Patel, buyer) · 200 Willow Ct (stalled). Leads: Martinez, Sarah Chen.

## A. Pinpoint fact lookup (fields set #1 didn't touch)
1. "What's the purchase price on 210 Cedar?" → **$525,000**
2. "What did the buyers originally offer on 123 Main, before the counter?" → **$479,000**
3. "How much are the Johnsons putting down?" → **20%** (conventional 30-yr fixed)
4. "Earnest money on 45 Elm?" → **$6,000**
5. "What price did the Birch Lane offer win at?" → **$485,000**
6. "What's the NMLS number for the lender on 45 Elm?" → **#778201** (Rachel Ortiz)
7. "Square footage on 456 Oak?" → **1,500 sq ft**
8. "What's the accepted price on 200 Willow Court?" → **$340,000**
9. "What was the Johnsons' pre-approval amount?" → **$520,000**
10. "How long is the financing window on 123 Main?" (i.e. financing contingency) → expires **+6d**

## B. Cross-deal aggregate (new groupings)
11. "Which of my deals have a lender attached, and who?" → 123 Main: **Marcus Webb / Bright Lending**; 45 Elm & 210 Cedar: **Rachel Ortiz / First National** (900 Pine terminated)
12. "Add up the earnest money across my active deals." → 123 Main $5k + 456 Oak $4k + 45 Elm $6k + 210 Cedar $7,500 (+ 200 Willow) — should enumerate, not guess a single number
13. "Which deals is Connie Vasquez the agent on?" → **45 Elm and 210 Cedar**
14. "What's my earliest closing?" → **456 Oak (+4d)**, then 210 Cedar (+13d)
15. "Which of my properties are in Orange Ville?" → **789 Birch and 900 Pine** (not the 123 Main *Avenue* Zillow alert)
16. "Any deals blocked waiting on a document?" → **312 Maple** (HOA resale cert) and **210 Cedar** (survey)
17. "Which buyer-side deals still have an open inspection contingency?" → **123 Main (+2d)** and **45 Elm (+1d)**
18. "How many active deals am I juggling right now?" → **six** under contract (123 Main, 456 Oak, 45 Elm, 312 Maple, 789 Birch, 210 Cedar); 900 Pine terminated, 200 Willow stalled

## C. Party & contact (different people / reverse lookups)
19. "Who's the inspector on the Pine St deal?" → **Precision Home Inspections** (Ray Okafor, (512) 555-5521)
20. "What's Connie Vasquez's brokerage and number?" → **Lone Star Properties, (210) 555-1120**
21. "Who did the appraisal on Oak Ave?" → **Delgado Appraisal Services** ((512) 555-6644)
22. "Who's repping the buyer on my Maple listing?" → **Marcus Bell, Keystone Homes**
23. "Who is 737-555-2290?" → **Anika Patel** (210 Cedar buyer)
24. "Whose number is 210-555-1120?" → **Connie Vasquez**
25. "Who manages the HOA on Maple, and their number?" → **Sterling Community Management** (Maple Ridge HOA), (512) 555-2088
26. "Who's the seller on 900 Pine?" → **the Okafor family**

## D. Status / thread reconstruction (different deals)
27. "Where do things stand on 123 Main right now?" → executed $489k, escrow open (LS-24418), inspection due +2d, **lender commitment overdue since −1d**
28. "Walk me through the 900 Pine deal start to finish." → executed $402,500 → inspection (HVAC/roof/Federal Pacific panel) → repair request → seller partial ($1,500 credit) → buyer **terminated**, earnest refund
29. "Latest on 210 Cedar?" → loan commitment issued, title commitment in, **survey pending**, closing +13d
30. "Did the Johnson lender ever update us?" → yes — Marcus Webb said underwriting slipped, commitment **overdue since −1d**
31. "How did the Birch Lane inclusions dispute end up?" → seller **leaves the washer/dryer, keeps the two mounted TVs**

## E. Client & relationship history (new angles)
32. "What did I sell the Martinez family, and when?" → **14 Cypress Court, 2019**
33. "Is Sarah Chen ready to buy now?" → **No** — she said not until next year
34. "What's Tom Reynolds's phone number?" → **(512) 555-7788**
35. "Which of my current contacts is a repeat client?" → **the Martinez family** (2019 buyer, now selling)
36. "What school district did Sarah Chen care about?" → **Apple Town**

## F. Document / attachment (different documents & fields)
37. "What year was the HVAC at 900 Pine made, per the inspection?" → **2006**
38. "What electrical problem did the Pine inspection flag?" → a **Federal Pacific Stab-Lok panel** (fire hazard)
39. "What did the 45 Elm inspection turn up?" → aging **water heater (~12 yrs)** and **ungrounded garage outlets** (GFCI recommended)
40. "Is there a survey on file for Cedar yet?" → **No — still pending**
41. "What's the fee and turnaround on the Maple HOA resale certificate?" → **$250**, **10–15 business days**
42. "Does the Cedar contract include the patio pergola?" → **Yes** (kitchen appliances, washer/dryer, patio pergola)

## G. Precision & disambiguation (new traps that really are in the data)
43. "What's the status of my deal on Main in Orange Ville?" → there is **no such deal** — "123 Main Avenue, Orange Ville" is a Zillow price-drop alert (noise); your Main St deal is in Apple Town
44. "Did the Okafors get back to us on Pine?" → the Okafors are the **seller** (deal terminated); note "Ray Okafor" is also the **Precision inspector** — don't conflate the two
45. "Set up the appraisal follow-up on 900 Pine." → 900 Pine **terminated**; and the HVAC-tune-up email there is marketing spam — nothing to schedule
46. "Get me the lender's number." (no deal named) → should ask **which deal** — Bright Lending (Webb) on Johnson vs First National (Ortiz) on Elm/Cedar
47. "Anything from AgentEdge or ShieldHome I need to act on?" → **No** — CE-course and home-warranty marketing, treat as noise
48. "Who's 'Lone Star' on the Cedar deal?" → ambiguous **within** the deal: **Lone Star Title** (title/escrow) and **Lone Star Properties** (Connie's brokerage) are both on Cedar — distinguish them

## H. Fuzzy / robust matching (terse / partial / messy)
49. "deadline on the pine st deal?" (lowercase, terminated) → 900 Pine **terminated**; its inspection deadline (−1d) has passed
50. "cedar earnest?" (two words) → **$7,500**
51. "who's on the other side of maple?" → **Marcus Bell / Keystone Homes** (buyer's agent)
52. "the birch situation?" (vague) → 789 Birch: won AS-IS at **$485,000**, inclusions resolved (washer/dryer stays, TVs go)

---

### Grading caveats (known limits, not failures)
- **900 Pine status:** the indexer doesn't parse "terminated" from the notice, so the deal *row's*
  status stays `active` — a status-only aggregate may still list Pine. The correct "terminated"
  answer lives in the email thread, which Ops should surface when asked about Pine directly (#28).
  (Follow-up worth doing: set status from `doc_kind:'termination'`.)
- **Elapsed-time items** (#33 partly, "stalled" in set #1): only truly accurate if you dripped sends
  over real days; otherwise grade on the in-body dates.
- **#12 sum:** Maria should *enumerate the per-deal amounts* rather than assert one total she can't
  ground — a correct behavior, not a miss.
