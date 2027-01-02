# Audit: investigate one question

State the question, expected behavior or contract, exact revision and relevant dirty changes,
read boundaries and excluded actions. Distinguish an audit of an existing delivery from an
exploratory assessment with no admitted implementation task.

Effective configuration, registry and capacity
evidence govern claims; model-name prose is not routing authority.

## Follow the evidence chain

Inventory files and artifacts relevant to the question, then follow producer/consumer and
authority dependencies across the boundary as needed to resolve the claim. Inventory every
tracked file only for a repository-wide audit. Account separately for relevant untracked,
generated, runtime, large and binary artifacts; explain exclusions and remaining coverage.

Trace ingress/surface → application contract and transition owner → ports/adapters → producer,
durable state/receipt and consumer, including effective principal, scope and policy/configuration.
Use the actual chain for the feature; this notation does not impose a new architecture.
Inspect relevant failure, cancellation, replay, isolation and recovery paths as source/evidence.
Keep production wiring separate from declarations, tests, mocks, fixtures and planned behavior.

Recheck important claims against another relevant source, such as the producer, consumer,
persisted receipt or actual entry wiring. Documents, projections and summaries that copy one
source are not independent corroboration. Your cross-check is not an independent reviewer PASS.
Generated exports and historical archives are evidence with provenance, never new authority.

## Findings

Describe capabilities as `çalışıyor`, `kısmen çalışıyor`, `yalnız görünüşte var`, `çalışmıyor` or
`kanıtlanamadı`, bound to the inspected revision, behavior and evidence level. `Çalışıyor` requires
matching execution/surface evidence; source wiring alone supports only a source-level conclusion.
Name the proved and unproved parts of partial behavior. Claim failure only with supporting evidence;
missing access, a missing observation or an unexecuted test is not proof of failure.

When an owner-admitted delivery is the reference, classify each finding as `BLOCKS_CURRENT_DONE`,
`RELATED_BUT_NONBLOCKING` or `UNRELATED` against that delivery's actual acceptance criteria.
Without such a delivery, group findings by their relation to the audit question and user impact;
do not invent a DONE gate or a new task to make the labels fit.

## Required output

Lead with the conclusion in plain Turkish, then provide concise file/line or receipt evidence,
revision and observation time, coverage counts by relevant domain, skipped artifacts with reasons,
findings and user impact, contradictions/HOLDs and proof limits. Explain confidence from the
available evidence rather than inventing numerical scores. Keep raw logs and large code dumps out.
Separate verified facts, proposals, assumptions and unknowns; include contrary evidence.

Finish with the recommended next decision or evidence needed. A proposed test, fix or document
change remains a proposal; implementation, independent PASS, outcome closure and release are
separate authorized workflows. Do not manufacture a fresh test result or completion from this audit.
