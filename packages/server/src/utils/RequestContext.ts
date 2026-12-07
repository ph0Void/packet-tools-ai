import { AsyncLocalStorage } from "node:async_hooks";

export interface RequestUser {
  id: string;
  username: string;
  role: string;

  autonomous?: boolean;

  // Modo planificación de un turno `@plan`: el middleware de plan filtra tools mutantes y el
  // supervisor investiga + propone sin ejecutar. Se puebla desde turnoStream con la
  // mención resuelta; cron y los evals no lo pasan (undefined = modo normal).
  planRequired?: boolean;

  // Origen del turno cuando NO es una petición del chat ("cron" lo puebla el ejecutor de
  // automatizaciones). Se usa para prohibir la gestión de cronjobs desde un turno de cron.
  origin?: string;

  // Allowlist de equipos del turno (automatizaciones agénticas con equipos asignados). Si
  // está presente, cualquier tool que reciba un `providerId` ajeno se rechaza.
  deviceAllowlist?: string[];

  approvalChannel?: {
    emit: (event: string, data: unknown) => void;
    chatId: string;
  };

  terminalSessionId?: string;

  terminalContextLines?: number;

  terminalOrigin?: "terminal" | "chat";

  mentionedProviderId?: string | null;

  connectionProviderId?: string | null;

  connectionName?: string | null;

  connectionProtocol?: string | null;

  connectionFingerprint?: string | null;

  gns3ProjectId?: string | null;

  abortSignal?: AbortSignal;
}

export const requestContext = new AsyncLocalStorage<RequestUser>();
