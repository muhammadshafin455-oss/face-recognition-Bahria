import { useState, type ReactNode } from "react";
import { Download } from "lucide-react";
import { errorMessage } from "@/api/client";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";

/** Downloads with this tab's own login (per-tab sessions), unlike a plain <a href>. */
export function DownloadButton({ onDownload, children, variant }: {
  onDownload: () => Promise<void>;
  children: ReactNode;
  variant?: "primary" | "secondary";
}) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return (
    <Button
      variant={variant}
      loading={busy}
      icon={<Download className="h-4 w-4" aria-hidden />}
      onClick={async () => {
        setBusy(true);
        try {
          await onDownload();
        } catch (e) {
          toast.error("Download failed", errorMessage(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      {children}
    </Button>
  );
}
