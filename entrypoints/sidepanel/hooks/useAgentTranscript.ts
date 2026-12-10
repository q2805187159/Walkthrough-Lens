import { useEffect, useState } from 'react';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { createStorage, listAgentTranscript, openWalkthroughDB } from '../../../src/storage/db';

async function loadTranscript(sessionId: string): Promise<AgentMessage[]> {
  try {
    const storage = createStorage(await openWalkthroughDB());
    try {
      return (await listAgentTranscript(storage, sessionId))?.messages ?? [];
    } finally {
      storage.db.close();
    }
  } catch {
    return [];
  }
}

interface TranscriptState {
  /** Session the loaded messages belong to; stale results are ignored via this key. */
  sessionId: string;
  messages: AgentMessage[];
  loaded: boolean;
  loadedKey: unknown;
}

/**
 * Loads the session's persisted pi Agent transcript (IndexedDB `agentTranscripts`, DB v4)
 * so a reopened or refreshed side panel restores the full tool-call and conversation
 * history. Older sessions without one render from their chat messages instead.
 */
export function useAgentTranscript(sessionId: string, reloadKey: unknown) {
  const [state, setState] = useState<TranscriptState>({
    sessionId: '',
    messages: [],
    loaded: false,
    loadedKey: undefined,
  });
  useEffect(() => {
    let current = true;
    void loadTranscript(sessionId).then((messages) => {
      if (current) setState({ sessionId, messages, loaded: true, loadedKey: reloadKey });
    });
    return () => {
      current = false;
    };
  }, [sessionId, reloadKey]);
  // Messages from a previous session are never shown while the new one is loading.
  return state.sessionId === sessionId
    ? state
    : { sessionId, messages: [], loaded: false, loadedKey: undefined };
}
