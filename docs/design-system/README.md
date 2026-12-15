# VEYRA Design System (v1)

Shared by every VEYRA application; each app sets only its accent colour. Implementation: `apps/web/src/styles/tokens.css` and `apps/web/src/components/ui`. When a second VEYRA web app exists, these move to a shared `packages/ui`.

## Principles
Calm, precise, financial-grade. Few colours, clear hierarchy, borders over shadows, no decorative gradients or gratuitous motion. Status is always text + colour, never colour alone. Undo over confirmation dialogs; confirm only irreversible financial actions.

## Tokens
| Group | Tokens |
|---|---|
| Neutrals (master brand) | `--n-0 … --n-900` (cool grey) |
| Accent (VEYRA Sales) | `--accent-50/100/500/600/700` deep teal (`#0f766a` primary) |
| Semantic | `--success-*`, `--warning-*`, `--danger-*`, `--info-*` (50 background, 600 foreground) |
| Roles | `--bg`, `--surface`, `--surface-muted`, `--border`, `--border-strong`, `--text`, `--text-muted`, `--text-subtle`, `--focus-ring` |
| Type | Inter (self-hosted via next/font), sizes 12/13/14/16/20/24, line height 1.5; tabular numerals for money (`.num`) |
| Spacing | 4px base: `--s-1 … --s-12` |
| Shape | `--radius-sm` 4px, `--radius` 6px; `--shadow-overlay` for dialogs only |
| Motion | `--motion` 120ms ease-out, colour/background only |

## Components (v1)
Button (primary, secondary, ghost, danger; loading state), Field (label, hint, error with `role="alert"`), Input, Select, Badge (neutral, success, warning, danger, info, accent), Alert (error, success, info), Loading, EmptyState, PageHeader, Section, Row, Actions, Table (sticky header), Dialog (Esc to close, focus first control). Shell: sidebar with brand mark, organization switcher, permission-filtered navigation, user footer.

## Accessibility
WCAG 2.2 AA contrast for text on surfaces; every input has a label; errors linked to fields; keyboard focus ring on all interactive elements; dialogs are `aria-modal`.

## Planned
Combobox, date picker, money input, Kanban board, timeline, document line-item grid, toasts, command palette (⌘K), dark theme.
