# 12. Compliance documents come in legal packs, rendered from the description only

- Date: 2026-12-08
- Issue: #107

## Context
`renderCompliance(description, { locale })` renders one document, a
description of the processing for use as or in an annex to a works
agreement. That fits Germany (BetrVG § 87(1) No. 6), where Zählwerk
started. An operator elsewhere needs other documents for the same
configuration: every controller under the GDPR keeps a record of
processing activities (Art. 30) and tells visitors what is processed
(Art. 13); Austria has its own works-agreement rules; California asks
for opt-out signals to be honoured. The documents differ, the facts do
not: they all describe the same configuration.

Ports compare the annex with the TypeScript output, and hosts check the
generated file into their repositories, so the existing call and its
output must not change.

## Decision
- **A pack is a named set of documents for one jurisdiction.** Each
  document has an id, fixed headings and the locales it is written in.
  A document is rendered from the compliance description and nothing
  else: a pack takes no configuration, never changes what is recorded,
  kept or answered, and leaves the fingerprint alone. Two hosts with the
  same fingerprint get the same documents from the same pack.
- **Packs in this change.**
  - `eu` (GDPR): `record-of-processing`, an entry for the record of
    processing activities under the headings of Art. 30(1) GDPR, with
    the general description of the technical and organisational
    measures (Art. 30(1)(g)); and `privacy-policy`, the section on usage
    analytics for the privacy policy (the points of Art. 13 the
    software can state). English and German.
  - `de`: the documents of `eu`, unchanged, plus
    `works-agreement-annex`, the document `renderCompliance` has
    rendered since 0.2, byte for byte. English and German.
- **What the software cannot know stays a placeholder.** The controller,
  the purpose, the legal basis (and for a legitimate interest the
  interest pursued), other recipients, transfers to third countries,
  further measures of the operator and the visitors' rights are marked
  as to be filled in by the operator. Every statement outside a
  placeholder is read from the description or is a fixed property of
  the software (it stores into the host's own database and sends data to
  no one).
- **No legal advice.** Every document says that it describes the
  software and that the legal assessment stays with the parties (the
  operator, for the privacy-policy section). No document names a legal
  basis or claims that consent is or is not needed.
- **API.** `renderCompliance(description, { locale, pack, document })`.
  `pack` and `document` go together. Without both, the call renders the
  works-agreement annex, so the 0.2 call keeps its output. An unknown
  pack, a document the pack does not have, a locale the document is not
  written in, or only one of `pack` and `document` is refused with an
  error that names the accepted values; an unknown locale without a
  pack throws the `TypeError` it threw in 0.2. `COMPLIANCE_PACKS` lists the
  packs, their documents and locales, so a host can render all of them.
- **Ports.** The headings and the facts of each document are the spec;
  the wording may differ between SDKs, as for the annex. A port that
  renders the annex today keeps rendering it for the call without a
  pack.

## Research for the packs of J3 (#108)
What an operator of a first-party, cookieless usage analytics tool
needs, per jurisdiction. This is what the documents can draw on, not
legal advice; sources were checked on 2026-12-08.

- **EU, GDPR.** Record of processing (Art. 30(1)(a) to (g): controller
  and DPO, purposes, categories of data subjects and data, recipients,
  third-country transfers, erasure time limits "where possible", a
  general description of the Art. 32(1) measures "where possible").
  Information to data subjects (Art. 13, including the legitimate
  interests pursued where Art. 6(1)(f) is the basis, and the storage
  period or its criteria). Device access is a separate question under
  Art. 5(3) ePrivacy Directive; the EDPB's Guidelines 2/2023 (version
  2.0, 7 October 2024) read its scope broadly, including tracking pixels
  and URL tracking.
- **Germany.** TDDDG § 25: storing or reading information on the device
  needs consent unless strictly necessary; the DSK's guidance for
  digital services interprets this, and commentators read it as leaving
  server-side reach measurement outside § 25 while the EDPB reads
  Art. 5(3) more broadly. BetrVG § 87(1) No. 6: co-determination for
  technical devices objectively suitable to monitor behaviour or
  performance. Suitability suffices, intent does not matter (BAG,
  14 September 1984, 1 ABR 23/82; confirmed by BAG, 16 July 2024,
  1 ABR 16/23, on a headset system). Software run on a computer is such
  a device, and performance data of a group can count where the
  monitoring pressure reaches its members (BAG, 26 July 1994,
  1 ABR 6/94).
- **Austria.** ArbVG § 96(1) No. 3: control measures and technical
  systems that affect human dignity need a works agreement, and the
  works council's consent cannot be replaced by the arbitration body
  (Schlichtungsstelle); for some systems under § 96a the arbitration
  body can replace it. Without a works council, AVRAG § 10 requires each
  employee's consent. A pack document would be an annex for a works
  agreement under § 96 or § 96a ArbVG.
- **France.** The CNIL exempts audience measurement from consent under
  conditions: the trackers serve only audience measurement, produce
  anonymous statistics, are not combined with other data or passed on,
  and users are informed and can object. The CNIL publishes a
  self-assessment for tools. A pack document would show the conditions
  against the description.
- **United Kingdom.** UK GDPR keeps the record (Art. 30) and the
  information duties. The Data (Use and Access) Act 2025 amends PECR so
  that storage or access used only for statistics about the operator's
  own service needs no prior consent, with clear information and a way
  to object; the ICO's guidance on storage and access technologies
  explains it. Check the commencement and the final ICO guidance when
  J3 starts.
- **Switzerland.** revFADP Art. 12: a record of processing activities
  (private organisations under 250 employees are exempt when the risk is
  low). Art. 19: the duty to inform names at least the controller's
  identity and contact, the purpose, and recipients or their categories.
- **California.** CCPA/CPRA: a privacy policy describing the categories
  of personal information collected and the consumer's rights (11 CCR
  § 7011). A business that sells or shares personal information must
  treat an opt-out preference signal such as Global Privacy Control as a
  valid opt-out (11 CCR § 7025). Zählwerk discloses nothing to third
  parties, and #109 lets it honour GPC on the server; a pack document
  would state both and leave the assessment to the operator.

**Retention in the annex** (#187). When a custom profile keeps raw
events for days but deletes their hashes at day close, the annex states
the two separately, with the wording of the record-of-processing entry:
the events for N days, their visitor hash deleted at day close. For the
built-in profiles, where events and hashes live equally long, the annex
is byte for byte what it was in 0.2.

### Sources
The legal sources the research above rests on; the full list with
links is in the pull request for #107.
- Regulation (EU) 2016/679 (GDPR), Art. 6(1)(f), 13, 30 and 32(1).
- Directive 2002/58/EC (ePrivacy Directive), Art. 5(3); EDPB
  Guidelines 2/2023 on the technical scope of Art. 5(3), version 2.0
  (7 October 2024).
- TDDDG § 25; DSK guidance for providers of digital services
  (Orientierungshilfe Digitale Dienste).
- BetrVG § 87(1) No. 6; BAG, 14 September 1984, 1 ABR 23/82; BAG,
  26 July 1994, 1 ABR 6/94; BAG, 16 July 2024, 1 ABR 16/23.
- ArbVG § 96(1) No. 3 and § 96a; AVRAG § 10.
- CNIL guidance on audience measurement exempt from consent, and its
  self-assessment for audience measurement tools.
- UK GDPR Art. 13 and 30 (the retained text of Regulation (EU) 2016/679); PECR reg. 6 as amended by the Data (Use and Access)
  Act 2025; ICO guidance on storage and access technologies.
- Federal Act on Data Protection (revFADP), Art. 12 and 19.
- CCPA as amended by the CPRA; its regulations 11 CCR § 7011 and
  § 7025.

## Packs of J3 (#108)
`at`, `fr`, `uk`, `ch` and `us-ca` are built as the research above
describes. Locales were chosen where this decision named none: `at`
reuses the `eu` documents (English, German) and offers the annex with a
note naming ArbVG § 96(1) No. 3 and § 96a; `fr` has one document, the
audience-measurement check, in French and English, and no French record
or privacy policy; `uk` is English; `ch` is German and English (no
French); `us-ca` is English. The `fr` check reads four criteria of the
CNIL from the description and reports a result for each; three always stay
with the operator (the purpose, cross-referencing with other data, and the
information and objection of users). A result says what the configuration does, not that
the exemption applies.

Not verified against the primary text when the packs were written (the
legislation and regulator sites were not reachable): the commencement of
the Data (Use and Access) Act 2025 amendments to PECR and the ICO's
final guidance, which secondary sources date to 5 February 2026 and
29 April 2026; the CNIL's criteria beyond the four above; the contents
of 11 CCR § 7011(e) and § 7025. The documents therefore state no PECR
or CNIL rule beyond those four criteria, and no California rule beyond
the placeholders. The French text needs a native-speaker check.

## Alternatives considered
- **A function per document** (`renderRecordOfProcessing`, …): the
  number of exports grows with every pack; one function with a pack and
  a document keeps the API stable.
- **A pack option on the configuration:** would put the jurisdiction
  into the fingerprint and suggest that it changes what is recorded. It
  does not.
- **Make `pack` default to `eu`:** would change what the 0.2 call
  renders.
- **Fill in the legal basis (legitimate interest) by default:** that is
  the operator's assessment, not a property of the software.

## Consequences
- An operator gets the GDPR record entry and the privacy-policy section
  from the same configuration as the annex, and a CI check can compare
  each of them with the checked-in file.
- Each new pack adds documents, not options; J3 adds `at`, `fr`, `uk`,
  `ch` and `us-ca` this way.
- Ports have two more documents per locale to render; their headings and
  facts are fixed by the spec.
