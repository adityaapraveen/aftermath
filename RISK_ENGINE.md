# Risk and evidence

Score version 1 uses the finding and the state known when the observation was ingested. Identical inputs yield the same integer score. Severity describes the issue, confidence describes the evidence, and the score prioritizes work within a workspace.

- **Proximity** contributes up to 25 points. It falls linearly from 25 for a due or past event to zero for events 90 or more days away. Findings without dates contribute zero here.
- **Impact** contributes 5, 10, 16, or 20 points for low through critical severity.
- **Confidence** contributes 15 points for high and 10 for medium-confidence evidence.
- **Asset criticality** contributes 4, 10, or 15 points for low, standard, or critical assets.
- **Dependency reach** contributes 3 points per reachable downstream asset up to 15. A cycle never counts the original asset against itself.
- **Occurrence** adds 10 points for an existing misconfiguration or an event that has already happened.
- **Mitigation** subtracts 30% of the subtotal, rounded to a whole point, when the workspace marks the asset as mitigated.

Successful observations update the score and record a history entry when it changes. Graph edges or asset criticality changes affect the score at the next observation. The finding detail shows contributing factors and dependency paths.

Certificates retain exact UTC deadlines. Lifecycle schedules and credential metadata use calendar dates. A finding can be assigned to a workspace member, acknowledged, resolved, snoozed for up to 90 days, accepted, or marked as a false positive. Recurring evidence can reopen a resolved finding. Accepted findings and false positives stay in the findings history. A notification already queued can still be delivered after a disposition change.
