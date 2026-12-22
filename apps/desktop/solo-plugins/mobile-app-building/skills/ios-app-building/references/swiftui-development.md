# SwiftUI implementation and refactoring

Observe the state, navigation, dependency injection, and naming of neighboring pages first, and use APIs per the current minimum OS version. Do not rewrite an existing MVVM, UIKit, or framework setup for one small change.

## State and lifecycle

| Ownership | Appropriate tool |
|---|---|
| Lightweight value owned by a page | @State |
| Child view editing a parent's value | @Binding |
| Observable reference owned by a page, iOS 17+ | @State + @Observable |
| Reference state on iOS 16 and earlier | @StateObject at the owner, @ObservedObject where injected |
| Cross-scene services | Inject via the environment per existing convention; prefer explicit parameters for local dependencies |

Decide who creates and destroys the state before choosing a wrapper; do not create a persistent database for a simple counter. Lists use stable business IDs — never generate UUIDs inside body. Move complex state into models/services and extract reusable UI into standalone Views, but do not mechanically split files over a fixed line count.

`.task(id:)` fits async work that varies with input: let cancellation propagate downward, do not surface cancellation as a user error, and never let late results overwrite newer input. Model loading, empty, failure, and retry states explicitly. Avoid network requests, sorting large collections, or image decoding inside body.

## Navigation and presentation

Follow the existing NavigationStack/router; each tab keeps its own history. Use a selection model or an enum for mutually exclusive sheet state instead of multiple booleans that can all be true. Distinguish a sheet's temporary editing values from the persisted values after submission; verify confirm, cancel, and back paths. Test deep links and state restoration from entry point to destination — proving a button called a function is not enough.

## Previews and accessibility

Use local fixtures and mock services to show normal, empty, error, and long-text/large-type states; previews never hit real paid APIs or bind real logins. Give interactive controls stable accessibilityIdentifier/readable labels, and keep Dynamic Type, VoiceOver, light/dark appearance, and Reduce Motion support. A compiling preview does not prove the main app lifecycle works, and a screenshot is no substitute for a real tap.

## Verification by change type

- Logic changes: cover key states, repeated taps, cancellation, and restoration.
- Visual changes: inspect the actual runtime layout; check long text/sizes/light-dark appearance on every affected page.
- Performance issues: establish a same-device, same-configuration, same-data baseline first; collect evidence per the specialized guide — do not claim device-grade performance from smooth simulator animations.

These are conditional decisions, not a checklist every task must fully execute. For API details see the [Apple SwiftUI documentation](https://developer.apple.com/documentation/swiftui); stay compatible with the project's OS version.

## Topic references (English)

The full searchable catalog is [components-index](swiftui/components-index.md); below are direct links to high-frequency topics. Read on demand; do not load them all.

- [app-wiring](swiftui/app-wiring.md) — root shell: TabView + NavigationStack, environment injection, SwiftData container.
- [navigationstack](swiftui/navigationstack.md) — enum routing with per-tab independent history.
- [sheets](swiftui/sheets.md) — enum-driven centralized modal routing.
- [list](swiftui/list.md) — list reuse, selection, and stable IDs.
- [form](swiftui/form.md) + [focus](swiftui/focus.md) — form structure, validation, and field focus.
- [searchable](swiftui/searchable.md) + [async-state](swiftui/async-state.md) — search UI and async cancellation/races (generation-check pattern included).
- [theming](swiftui/theming.md) — semantic themes, environment injection, Dynamic Type.
- [liquid-glass](swiftui/liquid-glass.md) — iOS 26+ Liquid Glass implementation and fallbacks for older systems.
- [previews](swiftui/previews.md) — #Preview fixtures and isolated rendering.
- [performance](swiftui/performance.md) — stable identity and render-cost guardrails.
- [view-refactor](swiftui/view-refactor.md) — refactor decisions driven by complexity and state boundaries, not mechanical line-count splits.

For iPad/macOS multi-column layouts see [split-views](swiftui/split-views.md); other macOS-specific topics (Settings scene, menu bar) are indexed in [components-index](swiftui/components-index.md) — read only when the target platform requires.
