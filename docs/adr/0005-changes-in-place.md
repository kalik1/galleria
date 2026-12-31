# 5. A person's file is changed in place

Date: 2026-12-31. Status: accepted.

## Context

A target lists the applications of a repository that is older than Galleria
([ADR-0003](0003-git-layout.md)). Their files have comments, an order and
quotes of their own. Writing them again from the object would lose all that
and bury a small change in a large diff; leaving them read-only makes
Galleria useless for them.

## Decision

Only the chart's version and its values are changed, as text, at the place
the parser says they are. The new text is read again before it is offered:
the change has to be there, and every other thing has to be what it was. If
not, nothing is written.

A change made in the form goes into the text of the values the same way,
one setting at a time, so their comments stay too. Where that would write
another setting in another way (0644 as 644, an anchor as a copy), the form
says so and changes nothing: the text itself can still be edited.

What has a reach that does not show is not changed: anchors, aliases, merge
keys and tags, files a program writes, encrypted values. A values file that
other applications read is changed, and the dialog names them.

## Consequences

- The parser is `yaml`, which gives positions; `js-yaml` still writes whole
  files.
- Removing such an application, moving it or changing its sync policy stays
  a change in Git.
