import { describe } from 'vitest';
import { HomebridgeAPI as Api2 } from '../node_modules/homebridge/dist/api.js';
import { HomebridgeAPI as Api1 } from '../node_modules/homebridge-1/lib/api.js';
import { platformSuite } from './platformSuite.js';

describe('Homebridge 2', () => platformSuite(Api2));
describe('Homebridge 1.8', () => platformSuite(Api1));
