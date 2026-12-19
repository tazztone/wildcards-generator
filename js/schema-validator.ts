export type SchemaType = 'OBJECT' | 'ARRAY' | 'STRING' | 'NUMBER' | 'BOOLEAN';

export interface SchemaNode {
    type?: SchemaType | string;
    required?: string[];
    properties?: Record<string, SchemaNode>;
    items?: SchemaNode;
    description?: string;
}

export type SchemaDefinition = SchemaNode;

export interface ValidationResult {
    isValid: boolean;
    errors: string[];
}

/**
 * Validates data against a simplified JSON/Discovery-style schema.
 */
export function validate(data: unknown, schema: SchemaNode | null | undefined, path = 'root'): ValidationResult {
    const errors: string[] = [];

    if (!schema || typeof schema !== 'object') {
        errors.push(`${path}: Invalid schema definition provided.`);
        return { isValid: false, errors };
    }

    if (!schema.type) {
        errors.push(`${path}: Schema is missing the "type" property.`);
        return { isValid: false, errors };
    }

    switch (schema.type) {
        case 'OBJECT': {
            if (typeof data !== 'object' || data === null || Array.isArray(data)) {
                errors.push(`${path}: Expected an object, but got ${data === null ? 'null' : typeof data}.`);
                break;
            }
            const record = data as Record<string, unknown>;

            if (schema.required) {
                for (const key of schema.required) {
                    if (!Object.prototype.hasOwnProperty.call(record, key)) {
                        errors.push(`${path}: Missing required property "${key}".`);
                    }
                }
            }

            if (schema.properties) {
                for (const key in record) {
                    if (Object.prototype.hasOwnProperty.call(schema.properties, key)) {
                        const nestedValidation = validate(record[key], schema.properties[key], `${path}.${key}`);
                        if (!nestedValidation.isValid) {
                            errors.push(...nestedValidation.errors);
                        }
                    }
                }
            }
            break;
        }

        case 'ARRAY':
            if (!Array.isArray(data)) {
                errors.push(`${path}: Expected an array, but got ${data === null ? 'null' : typeof data}.`);
                break;
            }

            if (schema.items) {
                data.forEach((item, index) => {
                    const itemValidation = validate(item, schema.items, `${path}[${index}]`);
                    if (!itemValidation.isValid) {
                        errors.push(...itemValidation.errors);
                    }
                });
            }
            break;

        case 'STRING':
            if (typeof data !== 'string') {
                errors.push(`${path}: Expected a string, but got ${typeof data}.`);
            }
            break;

        case 'NUMBER':
            if (typeof data !== 'number' || !Number.isFinite(data)) {
                errors.push(`${path}: Expected a number, but got ${typeof data}.`);
            }
            break;

        case 'BOOLEAN':
            if (typeof data !== 'boolean') {
                errors.push(`${path}: Expected a boolean, but got ${typeof data}.`);
            }
            break;

        default:
            errors.push(`${path}: Unknown schema type "${schema.type}".`);
            break;
    }

    return {
        isValid: errors.length === 0,
        errors
    };
}
