# By group save/complete scroll and ordering

Refreshing after a save rebuilt the list from the newest PDF page. Loaded older groups temporarily disappeared, collapsing the scrollable list. If a selected group completed, selection fell back to the first/latest group. Older selected groups could also be appended out of source order during pagination.

Refresh now retains loaded groups until each PDF's authoritative page replaces its own groups. The final page removes any remaining obsolete groups. Server and client share the latest-PDF-first comparator, with physical page/row order within each PDF; save timestamps and pending counts do not reorder work. A completed selection advances to the next surviving neighbour, then the previous neighbour when necessary.

The group list captures its visible group and viewport offset immediately before publishing refreshed data and restores that anchor in a layout effect. If that anchor was completed, it retains the preceding pixel scroll position. New uploads above the viewport and native browser scroll anchoring do not cause a double adjustment.

Validation: 39 relevant tests pass, including the actual component save flow while an older page is delayed, adjacent selection after completion, newest-first ordering, stale-page cancellation, and scroll-anchor geometry. Targeted lint and production build pass. Scroll geometry was tested with DOM substitutes; an authenticated hosted browser was not controlled. This change has not been deployed by the assistant.
