---
name: app-ui-theme
description: 为 iOS、安卓和微信小程序界面选择并验证统一、精致的视觉风格；创建或修改可见界面与交互时使用，包括简单页面和小范围修改，尊重用户需求与已有设计。
---

# App UI design

Start with the user's brief and the existing product design. For a new app, choose a visual direction that supports its content and audience; make typography, spacing, color, navigation, controls, and states work together. A simple system-native screen can be the right design. Do not force a palette, gradient, illustration, card layout, or fixed number of sections on every app.

Use platform conventions and accessibility as design inputs: readable contrast and text sizes, touch targets, meaningful labels, and layouts that handle long text or different screen sizes. Keep important actions clear and avoid decorative elements that obscure the task.

Choose visual assets only when they improve the interface. Prefer existing project assets and an appropriate platform icon system; use code-drawn graphics or image generation when the design calls for them. Verify rights and provenance for external assets, and label generated placeholders when they are not final art. Emoji are acceptable when they fit the app, but should not stand in for missing interaction design.

When a compatible runtime is available, open and visually inspect the rendered build before delivery. For a new app, check the main flow and representative empty, loading, error, and completed states where relevant. For later edits, check the affected screen and behavior; a global theme change calls for representative layouts and supported appearances, not a replay of unchanged flows. Revise visible defects such as clipping, weak hierarchy, inconsistent controls, unreadable text, or misleading affordances. Without a runnable environment, follow the platform’s build/source-only fallback and disclose the visual and interaction verification gaps.
