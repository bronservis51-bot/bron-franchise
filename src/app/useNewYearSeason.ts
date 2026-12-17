import { useEffect, useState } from 'react';

const startsAt = Date.parse('2026-12-17T00:00:00+03:00');
const endsAt = Date.parse('2027-01-15T00:00:00+03:00');
const dayMs = 24 * 60 * 60 * 1000;

export function useNewYearSeason() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (now >= endsAt) return;
    const nextBoundary = now < startsAt ? startsAt : endsAt;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(nextBoundary - now, dayMs));
    return () => window.clearTimeout(timer);
  }, [now]);
  return now >= startsAt && now < endsAt;
}
