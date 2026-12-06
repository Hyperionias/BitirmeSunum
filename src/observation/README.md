# Visible observation

`visibility.ts`, `observer.ts` and `events.ts` are implemented. Distance (16-block limit) and line of sight are validated; raw loaded blocks do not count as visible information and resources behind walls are filtered out. Resource depletion is not inferred without re-observing the same position, and duplicate scan records are dropped.
