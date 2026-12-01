# Project direction

Hopline puts the evidence for a network incident beside the model that helps investigate it. A useful addition makes a device easier to understand, a finding easier to verify, or a proposed change easier to review.

| Area | Where contributions help |
| --- | --- |
| Evidence | Add compact, synthetic samples where a parser drops a routing context, misreads a column, or misses a vendor’s output. Include the command and the expected rows. |
| Privacy | Add fixtures for labels that survive masking. Show which hostname or description should disappear and which interface state, counter or route should remain usable. |
| Device support | Check a platform’s command classification and prompt handling against real equipment. Record the OS version and a sanitized transcript. |
| Distribution | Sign the Windows installer so updates install themselves there too. macOS builds are signed and notarized; Windows and Linux downloads are unsigned apart from checksums. |

[Architecture tour](contributing/architecture.md) · [Platform contributor guide](contributing/adding-a-platform.md) · [Technical follow-ups](BACKLOG.md) · [Open issues](https://github.com/manuutr/hopline-terminal/issues)
