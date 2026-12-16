import { useEffect, useRef, useState } from 'react';

export interface Destination { name: string; url: string }
export interface Service extends Destination {
  id: string;
  port: number;
  status: 'Running' | 'Starting' | 'External' | 'Stopped' | 'Unknown';
  canStart: boolean;
  revision: string;
}
interface Snapshot {
  connected: boolean;
  services: Service[];
  links: Destination[];
}

export function useDashboard(project: string, scope: string) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [offline, setOffline] = useState(false);
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState<string>();
  const start = useRef<(service: Service) => void>(() => {});

  useEffect(() => {
    const lifetime = new AbortController();
    const { signal } = lifetime;
    let timer: ReturnType<typeof setTimeout>;
    let version = 0;
    let pending: { service: Service; deadline: number } | undefined;

    function finish(error = '') {
      pending = undefined;
      setBusy(undefined);
      setFailure(error);
    }

    async function refresh() {
      clearTimeout(timer);
      const request = ++version;
      try {
        const res = await fetch('/api/dashboard?project=' + encodeURIComponent(project), { signal, headers: { 'X-Link-Scope': scope } });
        if (!res.ok) throw new Error();
        const next: Snapshot = await res.json();
        if (signal.aborted || request !== version) return;
        setSnapshot(next);
        setOffline(false);
        if (pending) {
          const current = next.services.find(s => s.revision === pending?.service.revision);
          if (!current) finish('Service configuration changed.');
          else if (current.status === 'Running') finish();
          else if (current.status === 'External') finish('The port is in use by an external process.');
          else if (Date.now() >= pending.deadline) finish('Service did not become ready. Check the dashboard.');
        }
      } catch {
        if (signal.aborted || request !== version) return;
        setOffline(true);
        if (pending) finish('Could not verify startup.');
      }
      timer = setTimeout(refresh, pending ? 1200 : 6000);
    }

    start.current = async service => {
      if (!service.canStart || pending || signal.aborted) return;
      ++version;
      clearTimeout(timer);
      pending = { service, deadline: Date.now() + 20000 };
      setBusy(service.id);
      setFailure('');
      try {
        const res = await fetch('/api/dashboard/start', { method: 'POST', signal,
          headers: { 'Content-Type': 'application/json', 'X-Commonroom': 'start', 'X-Link-Scope': scope },
          body: JSON.stringify({ project, serviceId: service.id, revision: service.revision }) });
        if (!res.ok) {
          const data = await res.json();
          if (!signal.aborted) finish(data.error || 'Start failed.');
        }
      } catch {
        if (!signal.aborted) finish('Start failed. Try again.');
      }
      if (!signal.aborted) void refresh();
    };
    void refresh();
    return () => { lifetime.abort(); clearTimeout(timer); };
  }, [project, scope]);

  return { snapshot, offline, busy, failure, start: (service: Service) => start.current(service) };
}
