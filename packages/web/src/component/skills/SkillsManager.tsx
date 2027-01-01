"use client";

import { useState } from "react";
import { BookOpen, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { notifyError } from "@/lib/notify";
import { playSound } from "@/lib/sounds/playSound";
import {
  deleteSkillAction,
  toggleSkillAction,
} from "@/action/SkillAction";
import SkillFormDialog from "@/component/skills/SkillFormDialog";
import type { Skill } from "@/service/SkillService";
import { interp } from "@/i18n/interp";
import { useT } from "@/hooks/useT";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

interface SkillsManagerProps {
  initialSkills: Skill[];
  canEdit: boolean;
  canDelete: boolean;
}

export default function SkillsManager({
  initialSkills,
  canEdit,
  canDelete,
}: SkillsManagerProps) {
  const t = useT();
  const skills = initialSkills;

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingSkill, setEditingSkill] = useState<Skill | null>(null);
  const [borrando, setBorrando] = useState<string | null>(null);
  const [alternando, setAlternando] = useState<string | null>(null);

  const eliminar = async (skill: Skill) => {
    const confirmado = window.confirm(
      interp(t.skills.toasts.deleteConfirm, { title: skill.title }),
    );
    if (!confirmado) return;

    setBorrando(skill.id);
    try {
      const res = await deleteSkillAction(skill.id);
      if (res.success) toast.success(res.message);
      else notifyError(res.message || t.skills.toasts.deleteFailed);
    } finally {
      setBorrando(null);
    }
  };

  const alternar = async (skill: Skill) => {
    setAlternando(skill.id);
    try {
      const res = await toggleSkillAction(skill.id, !skill.enabled);
      if (res.success) {
        toast.success(res.message);
        playSound("update");
      } else notifyError(res.message || t.skills.toasts.toggleFailed);
    } finally {
      setAlternando(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between rounded-xl border border-border/40 bg-muted/30 p-4 md:p-5">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <BookOpen className="h-5 w-5 text-primary" />
            {t.skills.title}
          </h1>
          <p className="text-sm text-muted-foreground mt-2">
            {t.skills.subtitlePrefix}{" "}
            <code className="font-mono text-xs">@skill:&lt;id&gt;</code>
            {t.skills.subtitleSuffix}
          </p>
        </div>

        {canEdit && (
          <Button
            onClick={() => {
              setEditingSkill(null);
              setDialogOpen(true);
            }}
            className="gap-2 self-start sm:self-auto shrink-0"
          >
            <Plus className="h-4 w-4" />
            {t.skills.new}
          </Button>
        )}
      </div>

      {skills.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border/60 p-8 text-center">
          <BookOpen className="mx-auto mb-2 size-6 text-muted-foreground/50" />
          <p className="text-sm text-muted-foreground">
            {t.skills.empty.title}
          </p>
          <p className="mt-1 text-xs text-muted-foreground/80">
            {t.skills.empty.hint}
          </p>
        </div>
      ) : (
        <ul className="space-y-2">
          {skills.map((skill) => (
            <li
              key={skill.id}
              className="rounded-lg border border-border/60 bg-card/40 p-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium">
                      {skill.title}
                    </span>
                    <Badge
                      variant="outline"
                      className="gap-1 font-mono text-[10px]"
                    >
                      <Sparkles className="size-2.5" />@{skill.slug}
                    </Badge>
                    {!skill.enabled && (
                      <Badge
                        variant="secondary"
                        className="font-mono text-[10px]"
                      >
                        {t.skills.form.disabled}
                      </Badge>
                    )}
                  </div>
                  {skill.description && (
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {skill.description}
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  {canEdit && (
                    <Switch
                      checked={skill.enabled}
                      disabled={alternando === skill.id}
                      onCheckedChange={() => alternar(skill)}
                      aria-label={
                        skill.enabled
                          ? interp(t.skills.actions.disable, {
                              title: skill.title,
                            })
                          : interp(t.skills.actions.enable, {
                              title: skill.title,
                            })
                      }
                    />
                  )}
                  {canEdit && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => {
                        setEditingSkill(skill);
                        setDialogOpen(true);
                      }}
                      className="cursor-pointer"
                      aria-label={interp(t.skills.actions.edit, {
                        title: skill.title,
                      })}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                  )}
                  {canDelete && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={borrando === skill.id}
                      onClick={() => eliminar(skill)}
                      className="cursor-pointer text-destructive hover:bg-destructive/10 hover:text-destructive"
                      aria-label={interp(t.skills.actions.delete, {
                        title: skill.title,
                      })}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      <SkillFormDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        skill={editingSkill}
      />
    </div>
  );
}
