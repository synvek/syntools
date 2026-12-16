import { useSyncExternalStore } from 'react';
import { getInlineSessionVersion, subscribeInlineSession } from './inlineSession';

/** Re-render the caller whenever the active inline rich-text session's selection/style changes */
export function useInlineRichTextSessionVersion(): number {
  return useSyncExternalStore(
    subscribeInlineSession,
    getInlineSessionVersion,
    getInlineSessionVersion,
  );
}
