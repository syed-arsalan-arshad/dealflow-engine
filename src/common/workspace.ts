import {
  BadRequestException,
  createParamDecorator,
  ExecutionContext,
} from "@nestjs/common";
import { isUUID } from "class-validator";
type ScopedRequest = {
  header(name: string): string | undefined;
  params: Record<string, string | undefined>;
};

export const WorkspaceId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const request = ctx.switchToHttp().getRequest<ScopedRequest>();
    const header = request.header("X-Workspace-Id");
    const path = request.params.workspaceId;
    if (
      !header ||
      !isUUID(header) ||
      typeof path !== "string" ||
      !isUUID(path) ||
      header.toLowerCase() !== path.toLowerCase()
    ) {
      throw new BadRequestException(
        "X-Workspace-Id must be a UUID matching the workspace in the URL",
      );
    }
    return path.toLowerCase();
  },
);
