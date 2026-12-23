import { useEffect, useState } from "react";
import { ocrClient, type ModelTier, type TierCacheStatus } from "../lib/ocrClient";
import { Button, Checkbox, Dialog } from "./ui";

interface SettingsDialogProps {
  modelTier: ModelTier;
  onModelTierChange: (tier: ModelTier) => void;
  externalEnabled: boolean;
  onExternalEnabledChange: (enabled: boolean) => void;
  endpoint: string;
  onEndpointChange: (value: string) => void;
  isEndpointValid: boolean;
  apiKey: string;
  onApiKeyChange: (value: string) => void;
  correctionCount: number;
  canExportCorrections: boolean;
  onExportCorrections: () => void;
  onClose: () => void;
}

const MODEL_OPTIONS: ReadonlyArray<{
  tier: ModelTier;
  label: string;
  description: string;
}> = [
  {
    tier: "core",
    label: "Glyph Core (6.4 MB, default)",
    description: "Fast on-device recognition for printed pages and everyday scans.",
  },
  {
    tier: "plus",
    label: "Glyph Plus (30.5 MB)",
    description: "Higher accuracy for dense or difficult handwriting.",
  },
];

export function SettingsDialog({
  modelTier,
  onModelTierChange,
  externalEnabled,
  onExternalEnabledChange,
  endpoint,
  onEndpointChange,
  isEndpointValid,
  apiKey,
  onApiKeyChange,
  correctionCount,
  canExportCorrections,
  onExportCorrections,
  onClose,
}: SettingsDialogProps) {
  const [tierCache, setTierCache] = useState<TierCacheStatus>({ core: false, plus: false });
  useEffect(() => ocrClient.subscribeTierCache(setTierCache), []);
  const endpointInvalid = endpoint.trim() !== "" && !isEndpointValid;
  return (
    <Dialog title="Settings" onClose={onClose}>
      <section className="space-y-2.5">
        <h3 className="text-base font-semibold">Recognition model</h3>
        <fieldset className="space-y-2">
          <legend className="sr-only">Recognition model</legend>
          {MODEL_OPTIONS.map((option) => {
            const selected = modelTier === option.tier;
            const cached = tierCache[option.tier];
            return (
              <label
                key={option.tier}
                className={`flex cursor-pointer items-start gap-2.5 rounded border px-3 py-2.5 transition-colors ${
                  selected ? "border-action bg-tint" : "border-rule bg-paper hover:bg-tint/50"
                }`}
              >
                <input
                  type="radio"
                  name="recognition-model-tier"
                  value={option.tier}
                  checked={selected}
                  onChange={() => onModelTierChange(option.tier)}
                  className="mt-1 size-4 shrink-0 accent-action"
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{option.label}</span>
                    <span className="text-xs text-muted">
                      {cached ? "Cached" : "Downloads on scan"}
                    </span>
                  </span>
                  <span className="mt-0.5 block text-sm text-muted">{option.description}</span>
                </span>
              </label>
            );
          })}
        </fieldset>
      </section>
      <section className="mt-5 space-y-3 border-t border-rule pt-4">
        <h3 className="text-base font-semibold">Translation</h3>
        <Checkbox checked={externalEnabled} onChange={onExternalEnabledChange}>
          Send text to an online translation service
        </Checkbox>
        {externalEnabled && (
          <>
            <label className="block">
              Service address
              <input
                type="url"
                value={endpoint}
                onChange={(e) => onEndpointChange(e.target.value)}
                placeholder="https://"
                aria-invalid={endpointInvalid}
                aria-describedby={endpointInvalid ? "endpoint-error" : undefined}
                className="control-input mt-1"
              />
            </label>
            {endpointInvalid && (
              <p id="endpoint-error" className="text-danger">
                Enter a full address starting with https:// or http://
              </p>
            )}
            <label className="block">
              API key (optional)
              <input
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(e) => onApiKeyChange(e.target.value)}
                className="control-input mt-1"
              />
            </label>
          </>
        )}
      </section>
      <section className="mt-5 flex items-center justify-between gap-3 border-t border-rule pt-4">
        <h3 className="text-base font-semibold">Training data</h3>
        <Button disabled={!canExportCorrections} onClick={onExportCorrections}>
          {correctionCount > 0 ? `Export ${correctionCount} samples` : "Export samples"}
        </Button>
      </section>
    </Dialog>
  );
}
