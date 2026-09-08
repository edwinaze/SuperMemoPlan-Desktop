import type { LucideIcon } from "lucide-react";
import {
  AlarmClock,
  BarChart3,
  Clock3,
  FileDown,
  Menu as MenuIcon,
  Pencil,
  Save,
  Scissors,
  SlidersHorizontal,
  Wrench,
} from "lucide-react";

interface ToolAction {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
}

interface ToolbarProps {
  onMenu: () => void;
  onSave: () => void;
  onBegin: () => void;
  onExport: () => void;
  onDelays: () => void;
  onEdit: () => void;
  onTotals: () => void;
  onAdjust: () => void;
  onSplit: () => void;
  onFix: () => void;
  canAct: boolean;
  menuOpen: boolean;
}

export function Toolbar(props: ToolbarProps) {
  const actions: ToolAction[] = [
    { label: "Menu", icon: MenuIcon, onClick: props.onMenu, active: props.menuOpen },
    { label: "Save", icon: Save, onClick: props.onSave },
    { label: "Begin", icon: Clock3, onClick: props.onBegin, disabled: !props.canAct },
    { label: "Export", icon: FileDown, onClick: props.onExport },
    { label: "Delays", icon: AlarmClock, onClick: props.onDelays },
    { label: "Edit", icon: Pencil, onClick: props.onEdit, disabled: !props.canAct },
    { label: "Totals", icon: BarChart3, onClick: props.onTotals },
    { label: "Adjust", icon: SlidersHorizontal, onClick: props.onAdjust, disabled: !props.canAct },
    { label: "Split", icon: Scissors, onClick: props.onSplit, disabled: !props.canAct },
    { label: "Fix", icon: Wrench, onClick: props.onFix, disabled: !props.canAct },
  ];

  return (
    <div className="toolbar" role="toolbar" aria-label="Plan tools">
      {actions.map(({ label, icon: Icon, onClick, disabled, active }) => (
        <button
          className={`tool-button${active ? " is-active" : ""}`}
          type="button"
          key={label}
          onClick={onClick}
          disabled={disabled}
          title={label}
        >
          <Icon size={15} strokeWidth={2} aria-hidden="true" />
          <span>{label}</span>
        </button>
      ))}
    </div>
  );
}
