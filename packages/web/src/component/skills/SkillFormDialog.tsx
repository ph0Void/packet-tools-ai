"use client";

import { useActionState } from "react";
import { Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import {
  createSkillAction,
  updateSkillAction,
  type FormSkillState,
} from "@/action/SkillAction";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/useT";
import { notifyError } from "@/lib/notify";
import { playSound } from "@/lib/sounds/playSound";
import type { Skill } from "@/service/SkillService";

interface SkillFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  skill: Skill | null;
}

const ESTADO_INICIAL: FormSkillState<Skill> = { success: false, message: "" };

export default function SkillFormDialog({
  open,
  onOpenChange,
  skill,
}: SkillFormDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
      >
        {open && (
          <Contenido
            key={skill?.id ?? "nueva"}
            skill={skill}
            onOpenChange={onOpenChange}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Contenido({
  skill,
  onOpenChange,
}: Omit<SkillFormDialogProps, "open">) {
  const t = useT();

  const [estado, guardar, guardando] = useActionState(
    async (prev: FormSkillState<Skill>, formData: FormData) => {
      const res = skill
        ? await updateSkillAction(prev, formData)
        : await createSkillAction(prev, formData);
      if (res.success) {
        toast.success(res.message);
        playSound(skill ? "update" : "create");
        onOpenChange(false);
      } else {
        notifyError(
          res.message ||
            (skill ? t.skills.toasts.updateFailed : t.skills.toasts.createFailed),
        );
      }
      return res;
    },
    ESTADO_INICIAL,
  );

  const errorFormulario =
    estado && estado.success === false && estado.message ? estado.message : "";

  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle>
          {skill ? t.skills.form.editTitle : t.skills.form.createTitle}
        </DialogTitle>
      </DialogHeader>

      <form action={guardar} className="space-y-4">
        <input type="hidden" name="id" value={skill?.id ?? ""} />

        {errorFormulario && (
          <p
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {errorFormulario}
          </p>
        )}

        <div className="space-y-1">
          <Label htmlFor="skill-title">{t.skills.form.titleLabel}</Label>
          <Input
            id="skill-title"
            name="title"
            defaultValue={skill?.title ?? ""}
            placeholder={t.skills.form.titlePlaceholder}
            className="text-sm"
          />
        </div>

        <div className="space-y-1">
          <Label htmlFor="skill-description">{t.skills.form.whenToUse}</Label>
          <Textarea
            id="skill-description"
            name="description"
            defaultValue={skill?.description ?? ""}
            placeholder={t.skills.form.whenToUsePlaceholder}
            rows={3}
            maxLength={1024}
            className="min-h-[84px] resize-y text-sm"
          />
        </div>

        {skill && (
          <p className="text-[11px] text-muted-foreground">
            {t.skills.form.identifier}{" "}
            <code className="font-mono">{skill.slug}</code>.{" "}
            {t.skills.form.identifierHintStart}{" "}
            <code className="font-mono">@skill:</code>{" "}
            {t.skills.form.identifierHintEnd}
          </p>
        )}

        <div className="space-y-1">
          <Label htmlFor="skill-content">{t.skills.form.content}</Label>
          <Textarea
            id="skill-content"
            name="content"
            defaultValue={skill?.content ?? t.skills.form.contentTemplate}
            rows={14}
            className="min-h-[280px] resize-y font-mono text-xs"
          />
          <p className="text-[11px] text-muted-foreground">
            {t.skills.form.contentHint}
          </p>
        </div>

        <div className="flex justify-end gap-2 border-t border-border/60 pt-4">
          <Button
            type="button"
            variant="outline"
            disabled={guardando}
            onClick={() => onOpenChange(false)}
          >
            {t.common.cancel}
          </Button>
          <Button type="submit" disabled={guardando} className="gap-2">
            {guardando ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Save className="size-4" />
            )}
            {skill ? t.skills.form.saveChanges : t.skills.form.create}
          </Button>
        </div>
      </form>
    </div>
  );
}
