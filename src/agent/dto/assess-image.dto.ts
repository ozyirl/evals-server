import { IsIn, IsOptional, IsUrl, IsUUID } from 'class-validator';
import { Decider, DECIDERS } from '../enhancement.types';

/** Lets a client pick the run ID up front, so it can poll hop events mid-run. */
export class RunIdDto {
  @IsOptional()
  @IsUUID()
  runId?: string;

  /** Which model's decisions the gate and QA act on. Gemini when omitted. */
  @IsOptional()
  @IsIn(DECIDERS)
  decider?: Decider;
}

export class AssessImageDto extends RunIdDto {
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  imageUrl: string;
}

export class HumanLabelDto {
  /** Null clears a label set by mistake. */
  @IsIn(['ENHANCE', 'KEEP', null])
  label: 'ENHANCE' | 'KEEP' | null;
}
