import { closestCenter, DndContext, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVerticalIcon } from "lucide-react";
import { useGT } from "gt-react";
import type { ReactNode } from "react";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

export function ProjectOrderDragContext(props: {
  ids: string[];
  onMove: (from: string, to: string) => void;
  restrictToParent?: boolean;
  children: ReactNode;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const modifiers =
    props.restrictToParent === false
      ? [restrictToVerticalAxis]
      : [restrictToVerticalAxis, restrictToParentElement];
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={modifiers}
      onDragEnd={({ active, over }) => {
        if (over && over.id !== active.id) props.onMove(String(active.id), String(over.id));
      }}
    >
      <SortableContext items={props.ids} strategy={verticalListSortingStrategy}>
        {props.children}
      </SortableContext>
    </DndContext>
  );
}

export function SortableProjectRow(props: {
  as: "div" | "li";
  id: string;
  name: string;
  className?: string;
  children: (handle: ReactNode) => ReactNode;
}) {
  const gt = useGT();
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: props.id });
  const Tag = props.as;
  const handle = (
    <SharedTooltipTrigger
      label={gt`Drag to reorder ${{ name: props.name }}`}
      render={
        <span
          aria-hidden
          data-testid={`project-drag-handle-${props.name}`}
          ref={setActivatorNodeRef}
          onPointerDown={(event) => {
            event.stopPropagation();
            listeners?.onPointerDown?.(event);
            // Suppress the combobox's mouseup-to-select while releasing a dragged row.
            event.preventDefault();
          }}
          onClick={(event) => event.stopPropagation()}
          className="flex size-6 shrink-0 cursor-grab touch-none items-center justify-center text-muted-foreground hover:text-foreground active:cursor-grabbing"
        />
      }
    >
      <GripVerticalIcon aria-hidden className="size-3.5" />
    </SharedTooltipTrigger>
  );
  return (
    <Tag
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={props.className}
      data-dragging={isDragging || undefined}
    >
      {props.children(handle)}
    </Tag>
  );
}
