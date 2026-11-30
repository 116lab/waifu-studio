import { ApiError, listPromptModules, listTagGroups } from "../../api/client";
import type { Notice } from "../../i18n";
import { apiErrorNotices, requestError } from "../requestError";
import type { PromptModules } from "../../api/client";
import {
  mergePromptEntries,
  type LoadedPromptEntries,
} from "./promptPackEntries";

/** Up to three errors as they were given, then how many more there were. */
function packErrors(messages: Notice[], total: number): Notice {
  const shown = messages.slice(0, 3);
  const additional = total - shown.length;
  const more: Notice[] = additional > 0 ? [{ key: "tagGroups.pack.moreErrors", params: { count: additional } }] : [];
  return [...shown, ...more].reduce((first, second) => ({ key: "tagGroups.pack.joined", params: { first, second } }));
}

function packErrorsWarning(response: PromptModules): Notice | null {
  const total = Math.max(response.error_count, response.errors.length);
  if (total === 0) return null;
  const messages: Notice[] = response.errors.map(({ path, message }) => ({ text: `${path}: ${message}` }));
  return { key: "tagGroups.pack.errors", params: { count: total, errors: packErrors(messages, total) } };
}

function failedPackWarning(error: unknown): Notice {
  const notices = error instanceof ApiError ? apiErrorNotices(error) : [];
  const messages: Notice[] = notices.length > 0
    ? notices
    // fetch rejects with a TypeError when the api cannot be reached; an api error without text was answered.
    : [error instanceof TypeError ? { key: "tagGroups.pack.unreachable" } : requestError(error)];
  return { key: "tagGroups.pack.failed", params: { count: messages.length, errors: packErrors(messages, messages.length) } };
}

export async function loadPromptEntries(): Promise<LoadedPromptEntries> {
  const [groups, modulesResult] = await Promise.all([
    listTagGroups(),
    listPromptModules().then(
      (response) => ({ response, warning: packErrorsWarning(response) }),
      (error: unknown) => ({ response: null, warning: failedPackWarning(error) }),
    ),
  ]);
  return {
    entries: mergePromptEntries(groups, modulesResult.response?.modules ?? []),
    packWarning: modulesResult.warning,
  };
}
