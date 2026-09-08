import { Archive, CircleStop, FileImage, FilePlus2, FileText, FolderOpen, History, ListPlus, RotateCcw, SaveAll, Trash2, Unplug } from "lucide-react";

interface MenuItemProps {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
}

function MenuItem({ label, icon, onClick, disabled }: MenuItemProps) {
  return (
    <button type="button" role="menuitem" onClick={onClick} disabled={disabled}>
      {icon}
      <span>{label}</span>
    </button>
  );
}

interface PlanMenuProps {
  onClose: () => void;
  onNew: () => void;
  onOpen: () => void;
  onSaveAs: () => void;
  onExportMarkdown: () => void;
  onExportImage: () => void;
  onInsert: () => void;
  onDelete: () => void;
  onMerge: () => void;
  onTerminate: () => void;
  onArchive: () => void;
  onReset: () => void;
  onHistory: () => void;
  canHistory: boolean;
  canAct: boolean;
}

export function PlanMenu(props: PlanMenuProps) {
  const invoke = (callback: () => void) => () => {
    callback();
    props.onClose();
  };
  return (
    <div className="plan-menu" role="menu" aria-label="Plan menu">
      <div className="menu-group">
        <MenuItem label="New" icon={<FilePlus2 />} onClick={invoke(props.onNew)} />
        <MenuItem label="Open" icon={<FolderOpen />} onClick={invoke(props.onOpen)} />
        <MenuItem label="Save as" icon={<SaveAll />} onClick={invoke(props.onSaveAs)} />
        <MenuItem label="Version history" icon={<History />} onClick={invoke(props.onHistory)} disabled={!props.canHistory} />
        <MenuItem label="Export Markdown" icon={<FileText />} onClick={invoke(props.onExportMarkdown)} />
        <MenuItem label="Copy compact image" icon={<FileImage />} onClick={invoke(props.onExportImage)} />
      </div>
      <div className="menu-group">
        <MenuItem label="Insert" icon={<ListPlus />} onClick={invoke(props.onInsert)} />
        <MenuItem label="Delete" icon={<Trash2 />} onClick={invoke(props.onDelete)} disabled={!props.canAct} />
        <MenuItem label="Merge" icon={<Unplug />} onClick={invoke(props.onMerge)} disabled={!props.canAct} />
        <MenuItem label="Terminate" icon={<CircleStop />} onClick={invoke(props.onTerminate)} disabled={!props.canAct} />
      </div>
      <div className="menu-group">
        <MenuItem label="Archive" icon={<Archive />} onClick={invoke(props.onArchive)} />
        <MenuItem label="Reset" icon={<RotateCcw />} onClick={invoke(props.onReset)} />
      </div>
    </div>
  );
}
