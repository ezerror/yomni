import type { ReactNode, Ref } from "react";
import { ListFilter, Plus, RefreshCw, Search } from "@yomni/ui/icons";
import { Button, Input, Select } from "@yomni/ui/primitives";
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
        {copy(spec ? "chat" : "models")}
        <small>{count}</small>
      </h3>
      {children}
      <Input
        label={copy("search")}
        hideLabel
        placeholder={copy("search")}
        leftIcon={<Search size={14} />}
        disabled={disabled}
        value={query}
        onChange={onSearch}
      />
      {spec && onSpec && (
        <Select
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
          className="service-filter"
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
              {copy("only")} <small>{enabledCount}</small>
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
      </div>
    </header>
  );
}
