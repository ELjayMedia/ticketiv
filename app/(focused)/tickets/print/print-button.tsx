"use client";

import { Button } from "@/components/quiet/ui/button";
import { Icon } from "@/components/quiet/ui/icon";

export function PrintButton({ disabled }: { disabled?: boolean }) {
  return (
    <Button variant="primary" size="md" disabled={disabled} onClick={() => window.print()}>
      <Icon name="download" size={16} />
      Print or save as PDF
    </Button>
  );
}
