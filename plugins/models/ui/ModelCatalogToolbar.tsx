import type { ReactNode, Ref } from "react";
import { ListFilter, Plus, RefreshCw, Filter } from "@yomni/ui/icons";
import { Button, StudioSearch, StudioPick } from "@yomni/ui/primitives";
import { useModelCatalogCopy } from "./model-catalog-copy";

interface Props {
  count: number;
  enabledCount?: number;
  spec?: string | undefined;
  onSpec?: (v: string) => void;
  query: string;
  onSearch(query: string): void;
  enabledOnly: boolean;
  onFilter(enabledOnly: boolean): void;
  disabled: boolean;
  refreshing: boolean;
  onRefresh?: (() => void) | undefined;
  onAdd?: (() => void) | undefined;
  adding: boolean;
  addTrigger?: Ref<HTMLButtonElement>;
  children?: ReactNode;
}

export function ModelCatalogToolbar({
  count,
  enabledCount,
  spec,
  onSpec,
  query,
  onSearch,
  enabledOnly,
  onFilter,
  disabled,
  refreshing,
  onRefresh,
  onAdd,
  adding,
  addTrigger,
  children,
}: Props) {
  const copy = useModelCatalogCopy();
  return (
    <header className="service-model-toolbar model-catalog-toolbar">
      <h3>
        {copy(spec ? "chat" : "models")} <small>{count}</small>
      </h3>
      {onRefresh && (
        <Button
          className="service-fetch"
          variant="quiet"
          size="icon"
          title={copy("refresh")}
          disabled={disabled || refreshing}
          aria-busy={refreshing}
          onClick={onRefresh}
        >
          <RefreshCw size={14} />
        </Button>
      )}
      {children}
      <StudioSearch
        label={copy("search")}
        className="studio-catalog-search"
        disabled={disabled}
        value={query}
        onChange={onSearch}
      />
      {spec && onSpec && (
        <StudioPick
          mark={<Filter size={16} strokeWidth={1.75} />}
          className="studio-spec"
          label={copy("spec")}
          value={spec}
          disabled={disabled}
          onValueChange={onSpec}
          options={[
            { value: "all", label: copy("spec") },
            { value: "large", label: copy("large") },
            { value: "small", label: copy("small") },
          ]}
        />
      )}
      <div className="service-model-heading-actions">
        <Button
          className={
            enabledCount === undefined
              ? "service-filter"
              : "service-filter studio-only"
          }
          variant={enabledOnly ? "secondary" : "quiet"}
          size={enabledCount === undefined ? "icon" : "small"}
          aria-pressed={enabledOnly}
          aria-label={copy("enabled")}
          title={copy("enabled")}
          disabled={disabled}
          onClick={() => onFilter(!enabledOnly)}
        >
          {enabledCount === undefined ? (
            <ListFilter size={15} />
          ) : (
            <>
              {copy("only")} <b>{enabledCount}</b>
            </>
          )}
        </Button>
        {onAdd && (
          <Button
            variant="quiet"
            size="icon"
            title={copy("add")}
            ref={addTrigger}
            aria-expanded={adding}
            disabled={disabled || adding}
            onClick={onAdd}
          >
            <Plus size={15} />
          </Button>
        )}
      </div>
    </header>
  );
}
