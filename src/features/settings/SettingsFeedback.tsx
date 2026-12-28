import { useTranslation } from "react-i18next";
import { ApiError } from "@/lib/api";
import { settingsReformText } from "@/i18n/settingsReform";

export function SettingsFeedback({
  state,
}: {
  state: { isPending: boolean; isError: boolean; isSuccess: boolean; error: unknown };
}) {
  const { i18n } = useTranslation();
  const copy = settingsReformText(i18n.language);
  const error = state.error instanceof ApiError && state.error.status === 401 ? copy.sessionExpired : copy.saveError;
  return (
    <span className="eut-settings-feedback" role="status" data-error={state.isError || undefined}>
      {state.isPending ? copy.saving : state.isError ? error : state.isSuccess ? copy.saved : null}
    </span>
  );
}
