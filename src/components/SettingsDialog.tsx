import { Button, Checkbox, Dialog } from "./ui";

interface SettingsDialogProps {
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

export function SettingsDialog({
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
  const endpointInvalid = endpoint.trim() !== "" && !isEndpointValid;
  return (
    <Dialog title="Settings" onClose={onClose}>
      <section className="space-y-3">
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
