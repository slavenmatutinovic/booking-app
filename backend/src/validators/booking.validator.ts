import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { createBookingSchema } from '../../../shared/validators';
import { validateBody } from '../middleware/validateMiddleware';

const conditionalCreateSchema = z
  .object({
    requestId: z.string().min(1, 'requestId je obavezan'),
    capacity: z.coerce.number().int().min(1).max(20).optional(),
  })
  .strict();

/**
 * 🛡️ Conditional Validation Middleware (BUG-02 Fix)
 *
 * Intercepts incoming requests during the booking creation process.
 * If 'requestId' is detected inside the request payload, it bypasses full calendar schema checks
 * and strictly runs validation over personal guest metrics to eliminate Payload Injection vectors.
 *
 * Validated inputs are safely formatted, trimmed, and overwritten back into req.body.
 */
export const validateConditionalCreate = (
  req: Request,
  res: Response,
  next: NextFunction,
): void => {
  // Safe record structure mapping to bypass strict null pointer checks without utilizing 'any'
  const body = req.body as Record<string, unknown>;

  // Check if an administrative request approval chain is running
  if (body && typeof body.requestId === 'string' && body.requestId) {
    validateBody(conditionalCreateSchema)(req, res, next);
    return;
  }
  validateBody(createBookingSchema)(req, res, next);
};
