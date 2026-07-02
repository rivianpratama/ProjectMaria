# Email Search — test questions for Maria

Grounded in the seeded corpus (see ANSWERS.md for the full fact map). Dates are relative to the
**anchor you seeded with** (the send day): "+2d" = two days after that. Fixed facts (prices, names,
amounts, addresses) are exact. Ask these the way an agent would text; the → line is what Maria should
return if search is working.

Seeded deals: 123 Main St (Johnson, buyer) · 456 Oak Ave (Hail, listing) · 45 Elm St (Nguyen, buyer)
· 312 Maple St (Bauer, listing) · 789 Birch Ln (Kim, buyer, AS-IS) · 900 Pine St (Reynolds, buyer —
TERMINATED) · 210 Cedar Ave (Patel, buyer). Plus Martinez (repeat client), Sarah Chen (past lead),
200 Willow Ct (stalled), and ~40 noise emails.

---

## A. Pinpoint fact lookup (find one field in one deal)
1. "What's my inspection deadline on 123 Main Street?" → +2d (from the executed purchase agreement).
2. "When does the financing contingency expire on the Johnson deal?" → +6d.
3. "How much is the earnest money on the Patel contract?" → **$7,500** (210 Cedar).
4. "What did we finally accept on 123 Main?" → **$489,000**, 45-day close (offered $479k, countered $489k).
5. "What's the closing date on Oak Avenue?" → +4d (this week).
6. "Earnest money on 900 Pine?" → **$4,000**.
7. "What did we counter at on Maple Street?" → **$492,000** (buyer offered $485k).
8. "Who's the seller on 45 Elm?" → the **Alvarez family**.
9. "What's the escrow file number on 123 Main?" → **LS-24418** (Lone Star Title).
10. "What's the rent-back on Oak Ave?" → seller stays **7 days post-close at $95/day**.

## B. Cross-deal / pipeline search (aggregate over many emails)
11. "What deadlines do I have in the next 72 hours?" → **45 Elm inspection (+1d)**, **123 Main inspection (+2d)**, and flag the **123 Main lender commitment overdue since −1d**.
12. "What am I closing this week?" → **456 Oak Ave (+4d)**. (210 Cedar is later, ~+13d.)
13. "What contingencies are still open across all my deals?" → 123 Main (inspection +2d, financing +6d), 45 Elm (inspection +1d, home-sale), 312 Maple (HOA-doc), 210 Cedar (survey pending), etc.
14. "Has anything been sitting with no activity for over a week?" → **200 Willow Court** (last activity ~−11d).
15. "Which of my deals is a listing vs a buyer side?" → listings: 456 Oak, 312 Maple; buyer: 123 Main, 45 Elm, 789 Birch, 210 Cedar (900 Pine terminated).
16. "Am I good for the rest of the week — anything I'm missing?" → should surface 45 Elm deadline tomorrow + unresponsive listing agent, and the overdue 123 Main lender letter.
17. "Which deals is Dana Whitfield the agent on?" → **123 Main, 789 Birch, and 900 Pine**.

## C. Party & contact lookup (pull contact info from headers/signatures)
18. "What's the lender's contact on the Johnson deal?" → **Marcus Webb, Bright Lending**, NMLS #445120, (512) 555-8833.
19. "Who's handling title on Maple Street?" → **Lone Star Title & Escrow**, (512) 555-3400.
20. "What's the listing agent's email on Birch Lane?" → **Dana Whitfield**, Apex Realty Group, (512) 555-6677.
21. "Who's the closing attorney on Cedar?" → **Hardin & Cole, PLLC**, (512) 555-7010.
22. "Who's the lender on 45 Elm?" → **Rachel Ortiz, First National Mortgage**, NMLS #778201, (469) 555-2245.
23. "Who are all the parties on the 45 Elm deal?" → buyer Bao Nguyen, seller Alvarez family, listing agent Connie Vasquez, lender Rachel Ortiz (First National), title Lone Star, inspector Precision, attorney Hardin & Cole.
24. "Someone just texted me from 512-555-4821 — who is this?" → **Priya Johnson** (buyer on 123 Main; number is in her signature).

## D. Deal status / thread reconstruction
25. "Where are we on Oak Avenue?" → clear-to-close, seller signing scheduled, closing +4d; appraisal came in at $375,000; 7-day rent-back.
26. "Give me a quick timeline of everything on 312 Maple." → offer $485k → counter $492k → accepted → HOA cert ordered (still outstanding) → title commitment received.
27. "Has the seller/other side on 45 Elm responded to anything lately?" → **No — listing agent Connie has been silent ~3 days** (before the inspection deadline).
28. "What's the status of the appraisal on Oak Ave?" → ordered ~−13d; **came back at $375,000**, no issues.
29. "Where did 900 Pine end up?" → **terminated** after inspection; earnest ($4,000) refunded. (Should NOT read as active.)

## E. Client & relationship history
30. "Have I worked with the Martinez family before?" → **Yes — you helped them buy 14 Cypress Court in 2019**; now selling.
31. "What did Sarah Chen say she was looking for?" → 3-bed single-family **under $400,000**, Apple Town schools, yard for a dog, move-in ready.
32. "When did I last email Sarah Chen?" → your low-pressure "keep an eye out" reply (~−90d). *(Needs real elapsed time; see timing note.)*
33. "How many offers has Reynolds made and what happened?" → 900 Pine at $402,500 — **terminated after inspection**.
34. "What's Anika Patel's phone number?" → **(737) 555-2290** (from her signature).

## F. Document / attachment search
35. "Did we get the inspection report back on Pine?" → **Yes** (~−6d): HVAC end-of-life, cracked south-slope shingles, Federal Pacific panel.
36. "Did the HOA disclosure come in on Maple Street?" → **Not yet** — resale certificate ordered (10–15 business days, $250 fee); still outstanding.
37. "Did title send their commitment on Cedar?" → **Yes, received**; survey still pending.
38. "What repairs did the buyer ask for on Pine St?" → replace HVAC condenser; repair south-slope roof shingles; evaluate/replace the Federal Pacific panel.
39. "Is there an AS-IS addendum on Birch Lane?" → **Yes** (executed; inspection contingency waived).
40. "What's included in the sale at 123 Main?" → refrigerator, washer, dryer, window treatments, and the mounted TV.

## G. Precision & disambiguation — the "better than the doc" set (traps)
41. "Pull up the price drop on 123 Main." → should distinguish the **Zillow alert for 123 Main *Avenue*, Orange Ville** (noise) from the real **123 Main *Street*, Apple Town** deal — not conflate them.
42. "Someone wants to schedule an HVAC tune-up at 900 Pine — is that deal still on?" → **No, 900 Pine terminated**; that's an unsolicited marketing email, not deal activity.
43. "Get me Marcus's contact." → should ask **which Marcus**: Marcus **Bell** (buyer-agent, Keystone Homes) vs Marcus **Webb** (lender, Bright Lending) — two different people.
44. "What's Lone Star's number?" → should distinguish **Lone Star Title & Escrow** (title co) from **Lone Star Properties** (Connie Vasquez's brokerage) — same "Lone Star," different orgs.
45. "Did I get anything important from Zillow or the MLS this week?" → should treat the ~40 newsletters/alerts as **noise**, not deal activity.
46. "Show me the signed inclusions addendum on Birch." → the attachments are a **.docx and a phone photo (.jpg), not a parseable contract PDF** — Maria should say so, not invent contract facts.

## H. Fuzzy / robust matching
47. "What's the deadline on 123 Main St?" (abbreviated) → same as #1 — should match "123 Main Street".
48. "Status on the Cedar Ave deal?" (partial address) → 210 Cedar: clean, commitment issued, survey pending, closing +13d.
49. "What's going on with the Elm deal?" (no number) → 45 Elm: home-sale contingency, inspection due +1d, agent unresponsive.
50. "Find the email where the lender said the commitment would be late." → the Bright Lending message on 123 Main (commitment overdue since −1d).

---

### Timing note
Everything was delivered "now," so the elapsed-time questions (#14 stalled, #27 "silent 3 days",
#32 "last contact months ago") only read as truly old if you dripped sends over real days; otherwise
grade them on the in-body dates/references. All other questions work immediately.
