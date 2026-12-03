import type { OrderRepositoryPort } from "./ports";
import type { EmitLifecycleEmailService } from "./emit-lifecycle-email.service";

export interface ResendReceiptResult {
  state: "OK" | "NOT_FOUND";
}

export class ResendReceiptEmailService {
  constructor(
    private readonly repo: OrderRepositoryPort,
    private readonly email: EmitLifecycleEmailService,
  ) {}

  async execute(orderId: string): Promise<ResendReceiptResult> {
    const order = await this.repo.findById(orderId);
    if (!order) return { state: "NOT_FOUND" };
    // A fresh key per manual resend: the default per-order key would dedupe to the original dispatch.
    await this.email.emit(order, "order.receipt", {
      idempotencyKey: `order:${order.id}:order.receipt:resend:${crypto.randomUUID()}`,
    });
    return { state: "OK" };
  }
}
