import { useQuery } from '@tanstack/react-query';
import { command } from '../../platform/backend';
import { operationKey } from '../../platform/operation';
import type { Launch } from './LaunchChecklist';

export type Opening = Omit<Launch, 'stage'> & {
  additional?: boolean; id: string; city: string; place: string; note: string; revision: number; stage: Launch['stage'] | null;
};
export const openingKey = (partner?: string) => ['openings', partner] as const;
export function useOpenings(partner?: string) {
  return useQuery({
    queryKey: openingKey(partner), enabled: !!partner, staleTime: 0,
    refetchInterval: query => query.state.data && (!query.state.data.working || query.state.data.requests.length) ? 60_000 : false,
    queryFn: () => command<{ working: boolean; requests: Opening[] }>('opening_list', { partner }),
  });
}

export async function submitOpening(user: string, partner: string, city: string, place: string, note: string) {
  const args = { partner, city: city.trim(), place: place.trim(), note: note.trim() };
  const receipt = await operationKey(user, 'opening_submit', args);
  const id = await command<string>('opening_submit', { ...args, operation: receipt.id });
  receipt.complete();
  return id;
}
