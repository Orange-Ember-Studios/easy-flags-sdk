export interface EasyFlagsConfig {
  apiKey: string;
  spaceId: string;
  environmentId: string;
  baseUrl?: string;
  debug?: boolean;
}

export interface EvaluationOptions<T = any> {
  userId?: string;
  context?: Record<string, any>;
  defaultValue: T;
}

export interface EvaluationResult<T = any> {
  value: T;
  matched: boolean;
  reason?: string;
}
