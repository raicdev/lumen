import { t } from "../../lib/i18n";
import type { ViewFeatureApi } from "../types";
import { allowBinaryAsText } from "./files";

/** What a binary file shows instead of the text editor (VS Code's binary editor), with "Open Anyway". */
export function BinaryEditor({ path, api }: { path: string; api: ViewFeatureApi }) {
  return (
    <div className="preview-message binary-editor">
      <p>{t("The file is not displayed in the text editor because it is either binary or uses an unsupported text encoding.")}</p>
      <button
        type="button"
        className="preview-message-button"
        onClick={() => {
          allowBinaryAsText(path);
          // Reopen With → Text Editor: the binary tab gives way to a text tab in the same group.
          api.executeCommand("workbench.action.reopenTextEditor", path);
        }}
      >
        {t("Open Anyway")}
      </button>
    </div>
  );
}
