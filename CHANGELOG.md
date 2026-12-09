# Changelog

## 0.1.0

First release.

- **Library:**
  - deterministic world sessions with planted faults;
  - checks as data with a registry;
  - frozen sets, pinned by digest, with a source ledger;
  - free runs, and paid stages that admit, meter, journal and resume;
  - a spend boundary with adapters for OpenAI Responses and Anthropic Messages;
  - a call-by-call spend guard;
  - a write-ahead journal;
  - summaries;
  - a pre-registered promotion rule.
- **Example:** `examples/city-outings`, with two scripted arms and a Claude arm behind the boundary.
