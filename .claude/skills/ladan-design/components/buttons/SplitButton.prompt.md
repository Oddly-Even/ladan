Primary button joined to a caret that opens a menu of quick presets/variants. The console's "Ny åtkomst ▾" pattern.

```jsx
<SplitButton
  icon={<PlusIcon />}
  caret={<ChevronDownIcon />}
  onClick={openWizard}
  onCaretClick={openPresetMenu}
>
  Ny åtkomst
</SplitButton>
```

- The left half is the main action (opens the wizard); the caret opens a preset menu.
- Inherits primary styling — keep to one split button per surface.
