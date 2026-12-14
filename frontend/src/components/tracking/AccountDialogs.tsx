import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Api, type NewTrackedAccount, type TrackedAccount } from "@/lib/api";
import { Check, Copy, Download, Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";

const inputCls =
  "w-full h-9 rounded-md bg-[#0D1017] border border-white/[0.1] px-3 text-sm text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:border-[#F7A600]/60";

export function syncUrl() {
  return `${window.location.origin}/api/tracking/sync`;
}

export function AddAccountDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onCreated: (account: TrackedAccount, key: string) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const create = useMutation({ mutationFn: (body: NewTrackedAccount) => Api.createTrackedAccount(body) });
  const [form, setForm] = useState({ name: "", broker: "", login: "", server: "", currency: "USD" });
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const valid = form.name.trim() && form.login.trim() && form.server.trim() && form.currency.trim();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    create.mutate(
      form,
      {
        onSuccess: (res) => {
          qc.invalidateQueries({ queryKey: ["tracking-dashboard"] });
          setForm({ name: "", broker: "", login: "", server: "", currency: "USD" });
          onCreated(res.account, res.syncKey);
        },
        onError: (e) =>
          toast({ title: "Could not add account", description: String((e as Error)?.message || e), variant: "destructive" }),
      }
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-[#131722] border-white/[0.1] sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle className="text-base">Add MT5 account</DialogTitle>
          <DialogDescription className="text-xs">
            Enter the account details as shown in your MT5 terminal. No password is needed. The account
            syncs through a small EA you attach in MT5.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <Field label="Account name">
            <input className={inputCls} value={form.name} onChange={set("name")} placeholder="e.g. Gold scalping live" maxLength={60} autoFocus />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Login">
              <input className={inputCls} value={form.login} onChange={set("login")} placeholder="Account number" inputMode="numeric" maxLength={32} />
            </Field>
            <Field label="Currency">
              <input className={inputCls} value={form.currency} onChange={set("currency")} maxLength={8} />
            </Field>
          </div>
          <Field label="Server">
            <input className={inputCls} value={form.server} onChange={set("server")} placeholder="e.g. Exness-MT5Real8" maxLength={100} />
          </Field>
          <Field label="Broker (optional)">
            <input className={inputCls} value={form.broker} onChange={set("broker")} maxLength={60} />
          </Field>
          <button
            type="submit"
            disabled={!valid || create.isPending}
            className="w-full h-9 rounded-md bg-[#F7A600] text-black text-sm font-semibold hover:bg-[#F7A600]/90 disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            {create.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            Add account
          </button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-[10px] font-mono uppercase tracking-wider text-muted-foreground mb-1">{label}</span>
      {children}
    </label>
  );
}

export function SetupDialog({
  account,
  syncKey,
  onClose,
}: {
  account: TrackedAccount | null;
  syncKey: string | null;
  onClose: () => void;
}) {
  const url = syncUrl();
  return (
    <Dialog open={!!account && !!syncKey} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="bg-[#131722] border-white/[0.1] sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle className="text-base">Connect {account?.name}</DialogTitle>
          <DialogDescription className="text-xs">
            Copy the sync key now. It is shown only once. If you lose it, issue a new key from the account menu.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <CopyRow label="Sync URL" value={url} />
          <CopyRow label="Sync key" value={syncKey ?? ""} secret />
          <a
            href="/api/tracking/ea"
            download
            className="flex items-center justify-center gap-2 h-9 rounded-md border border-white/[0.12] text-sm text-foreground hover:bg-white/[0.05]"
          >
            <Download className="h-4 w-4" /> Download SeanAlgoTracker.mq5
          </a>
          <ol className="text-xs text-muted-foreground space-y-1.5 list-decimal pl-4">
            <li>
              In MT5 open <span className="text-foreground">File › Open Data Folder › MQL5 › Experts</span> and put the file there. Then refresh the Navigator.
            </li>
            <li>
              Go to <span className="text-foreground">Tools › Options › Expert Advisors</span>, tick <span className="text-foreground">Allow WebRequest</span> and add{" "}
              <span className="font-mono text-foreground">{window.location.origin}</span>.
            </li>
            <li>
              Log in to account <span className="font-mono text-foreground">{account?.login}</span>, drag the EA onto any chart, and paste the URL and key. Turn on Algo Trading.
            </li>
            <li>The first sync uploads your full history. After that it syncs every minute and after every closed trade.</li>
          </ol>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CopyRow({ label, value, secret }: { label: string; value: string; secret?: boolean }) {
  const [done, setDone] = useState(false);
  return (
    <div>
      <span className="block text-[10px] font-mono uppercase tracking-wider text-muted-foreground mb-1">{label}</span>
      <div className="flex items-center gap-2">
        <code className="flex-1 min-w-0 truncate h-9 leading-9 rounded-md bg-[#0D1017] border border-white/[0.1] px-3 text-xs font-mono text-foreground">
          {secret ? `${value.slice(0, 10)}${"•".repeat(16)}${value.slice(-4)}` : value}
        </code>
        <button
          type="button"
          onClick={() => {
            navigator.clipboard.writeText(value);
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          }}
          className="h-9 px-3 rounded-md border border-white/[0.12] text-xs text-foreground hover:bg-white/[0.05] inline-flex items-center gap-1.5 cursor-pointer"
        >
          {done ? <Check className="h-3.5 w-3.5 text-[#0ECB81]" /> : <Copy className="h-3.5 w-3.5" />}
          Copy
        </button>
      </div>
    </div>
  );
}
