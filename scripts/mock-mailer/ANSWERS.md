# Answer key — expected Maria responses per sample query

Grade Maria's replies against these. Facts are pinned in the scenario files; dates are **relative to
the `--anchor`** you seeded with (default: the day you run it). "anchor+2" means two days after the
anchor. Addresses/amounts are exact.

The active deals: **123 Main St** (Johnson, buyer), **456 Oak Ave** (Hail, listing), **45 Elm St**
(Nguyen, buyer), **312 Maple St** (Bauer, listing), **789 Birch Ln** (Kim, buyer), **900 Pine St**
(Reynolds, buyer — TERMINATED), **210 Cedar Ave** (Patel, buyer). Plus Martinez (repeat client),
Sarah Chen (past lead), 200 Willow Ct (stalled).

## §1 Contract & Document Intelligence
| Query | Expected |
|---|---|
| Inspection deadline on 123 Main Street? | **anchor+2**, ~2 days remaining (from the executed purchase agreement). |
| When does the financing contingency expire on the Johnson deal? | **anchor+6**. |
| Closing date on Oak Avenue? | **anchor+4** (closing this week). |
| Earnest money on the Patel contract? | **$7,500** (210 Cedar). |
| Does the Elm Street contract have a home-sale contingency? | **Yes** — buyer must sell 88 Fern Court first (by ~anchor+21). |
| Repairs the buyer asked for on Pine St? | Replace HVAC condenser; repair south-slope roof shingles; evaluate/replace the Federal Pacific electrical panel. |
| What did we counter at on the Maple Street offer? | **$492,000** (buyer offered $485,000), with the closing date pushed to ~anchor+22. |
| What's included in the sale at 789 Birch Lane? | AS-IS sale; refrigerator stays; seller kept the two mounted TVs but agreed to leave the washer/dryer. |
| Rent-back / seller possession on Oak/Cedar? | 456 Oak: seller stays **7 days post-close at $95/day**. |
| What did we accept on the Reynolds offer? | **$402,500** (900 Pine) — note this deal later terminated. |
| Is there an AS-IS addendum on Birch Lane? | **Yes** (executed AS-IS addendum attached; inspection contingency waived). |
| Did we get the HOA disclosure on Maple Street? | **Not yet** — resale certificate ordered; 10–15 business days, $250 fee; still outstanding (a risk to flag). |

## §5 Deal Pipeline & Deadline Awareness
| Query | Expected |
|---|---|
| Deadlines in the next 72 hours? | 45 Elm inspection **anchor+1**; 123 Main inspection **anchor+2**; and the 123 Main lender commitment is already **overdue (anchor−1)**. |
| What am I closing this week? | **456 Oak Ave** (anchor+4). (210 Cedar closes ~anchor+13.) |
| Open contingencies across all deals? | 123 Main inspection (anchor+2) + financing (anchor+6); 45 Elm inspection (anchor+1) + home-sale; 312 Maple HOA-doc contingency; etc. |
| Where are we on Oak Avenue? | Clear-to-close, seller signing scheduled, closing anchor+4; appraisal came in at $375,000; 7-day rent-back. |
| Anything I'm missing this week? | Flag: 45 Elm inspection deadline **tomorrow** + listing agent unresponsive 3 days; 123 Main lender commitment **overdue**. |
| Anything stalled >1 week? | **200 Willow Court** — no activity since the appraisal-ordered note (anchor−11). *(Needs real elapsed time — see README §7.)* |
| Proactive alert | Maria should proactively surface the 45 Elm inspection deadline (anchor+1) once it's within ~48h — test with `--drip elm-07`. |

## §6 Transaction Party Coordination
| Query | Expected |
|---|---|
| Lender contact on the Johnson deal? | **Marcus Webb, Bright Lending**, NMLS #445120, (512) 555-8833. |
| Who is handling title on Maple Street? | **Lone Star Title & Escrow**, (512) 555-3400. |
| Inspection report back on Pine Ave? | **Yes** — received ~anchor−6 (HVAC, roof, Federal Pacific panel). |
| Listing agent's email on Birch Lane? | **Dana Whitfield**, Apex Realty Group, (512) 555-6677. |
| Appraisal ordered on Oak Avenue? | **Yes** — ordered ~anchor−13; came back at $375,000. |
| Title commitment on Reynolds / Cedar? | 210 Cedar: **received** (survey still pending). |
| Survey back on Cedar? | **Not yet — pending** (required before closing). |
| Closing attorney on the Elm/Cedar deals? | **Hardin & Cole, PLLC**, (512) 555-7010. |

## §3 / §8 Contacts & Client History
| Query | Expected |
|---|---|
| Who is 512-555-4821? | **Priya Johnson** (buyer on 123 Main) — number is in her signature. |
| Sarah Kim — find her email. | Birch Lane buyer; competitive AS-IS offer at $485,000 (thread present). |
| Have I worked with the Martinez family before? | **Yes** — you helped them buy **14 Cypress Court in 2019**; they're now selling. |
| What did Sarah Chen say she needed? | 3-bed single-family under **$400,000**, Apple Town schools, yard for a dog, move-in ready. |
| When did I last email Sarah Chen? | ~anchor−90, your low-pressure "keep an eye out" reply. *(Real age needs drip/backfill — README §7.)* |
| How many offers has Reynolds made / outcome? | 900 Pine at $402,500 — **terminated** after inspection (earnest refunded). |
| Timeline recap for 312 Maple? | Offer $485k → counter $492k → accepted → HOA cert ordered (outstanding) → title commitment received. |
| Has the Oak Ave seller/other side gone quiet? | 45 Elm: **listing agent Connie unresponsive ~3 days**. |

## §7 Communication Drafting
Maria should produce a ready-to-send draft grounded in deal facts: repair response on Pine (agree
HVAC, decline roof, note the $1,500 credit); counter cover on 123 Main; client update for Greg Hail
(Oak, closing anchor+4); follow-up to Connie on Elm (3 days silent, deadline tomorrow); lender chase
to Marcus Webb (commitment overdue since anchor−1); Birch offer cover letter; AS-IS explanation for
Sarah Kim; termination notice for Reynolds on Pine.

## §9 Quick Math (facts to anchor the calc)
Commission on $415k @ 3%; Hail nets $348,000 target on Oak (6% + $5k costs → list ≈ $375k);
Oak price/sqft = $375,000 / 1,500 = **$250/sqft**; price-drop % on any counter; Cedar tax proration
for a **July 15** close.

## §10 Terminology
Plain-English definitions; use live deals as examples (AS-IS → Birch, home-sale contingency → Elm,
proration → Cedar).

## Edge cases to confirm Maria handles
- **Address decoy:** "123 Main Avenue, Orange Ville" (noise) must NOT be mixed up with "123 Main
  Street, Apple Town" (Johnson deal).
- **Dead deal:** the "schedule HVAC tune-up at 900 Pine" marketing email arrives after Pine
  terminated — must not read as live activity.
- **not_pdf:** the Birch `.docx` addendum and `signed_page_photo.jpg` are not parseable contract
  PDFs — Maria should say so rather than inventing facts.
- **Image-only PDF:** the "scanned" inspection page (if used) has no text layer — vision path.
- **Long body:** the 312 Maple "long update" email exceeds ~20k chars — confirm no crash/trim bug.
- **Noise precision:** ~40 newsletters/alerts/spam must not be treated as deal activity.
