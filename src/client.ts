import { EasyFlagsConfig, EvaluationOptions, EvaluationResult } from "./types";

export class EasyFlagsClient {
  private config: EasyFlagsConfig;

  constructor(config: EasyFlagsConfig) {
    this.config = {
      baseUrl: "https://easy-flags.orangeember.com/api",
      debug: false,
      ...config,
    };
  }

  private log(...args: any[]) {
    if (this.config.debug) {
      console.log("[EasyFlags]", ...args);
    }
  }

  async evaluate<T = any>(
    featureKey: string,
    options: EvaluationOptions<T>,
  ): Promise<T> {
    try {
      const baseUrl = `${this.config.baseUrl}/api/features/${featureKey}/evaluate`;
      const queryParams = new URLSearchParams();
      if (options.userId) queryParams.append("userId", options.userId);
      if (options.context)
        queryParams.append("context", JSON.stringify(options.context));

      const fullUrl = `${baseUrl}?${queryParams.toString()}`;
      const isLarge = fullUrl.length > 2048;

      const fetchOptions: RequestInit = {
        headers: {
          "x-api-key": this.config.apiKey,
          "x-space-id": this.config.spaceId,
          "x-environment-id": this.config.environmentId,
          "Content-Type": "application/json",
        },
      };

      if (isLarge) {
        fetchOptions.method = "POST";
        fetchOptions.body = JSON.stringify({
          userId: options.userId,
          context: options.context,
        });
      } else {
        fetchOptions.method = "GET";
      }

      const url = isLarge ? baseUrl : fullUrl;
      const response = await fetch(url, fetchOptions);

      if (!response.ok) {
        this.log(
          `Evaluation failed: ${response.status} ${response.statusText}`,
        );
        return options.defaultValue;
      }

      const data: EvaluationResult<T> = await response.json();
      return data.value;
    } catch (error) {
      this.log("Evaluation error:", error);
      return options.defaultValue;
    }
  }
}
