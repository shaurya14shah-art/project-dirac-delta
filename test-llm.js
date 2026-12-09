import { LLMService } from './src/ai/LLMService.js';
import { NeuralConfig } from './src/ai/NeuralConfig.js';
console.log("Using API Key:", NeuralConfig.OPENROUTER_API_KEY);

const service = new LLMService();
service.analyzeIntent("Hello Epsilon").then(res => {
  console.log("Response:", res);
}).catch(console.error);
