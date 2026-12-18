# deckent-gate

For user journeys and release acceptance apply 1–3. Report read-only findings with evidence and limits. Always apply 4–5.
1. Walk it yourself first: run the same path end to end on a real or disposable install. Runbooks and lane output are claims until re-run. Only person-only steps (sign-in, cards, consent) go to a person.
2. A person is never the test walker; BeUser agents walk journeys on the assembled release (`deckent-beuser`).
3. Done means the person's journey works. A pass after manual fixes is a failed journey: report it as a blocker with its person-step count.
4. A blocker, narrowing or deferral goes to the owner as a decision; never move it to a later release alone.
5. A promise without a changed check, gate or file is not a fix.
