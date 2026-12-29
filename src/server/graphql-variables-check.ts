import {
  GraphQLError,
  getOperationAST,
  getVariableValues,
  isNonNullType,
  type ValidationRule,
} from 'graphql';

/**
 * Of several wrong variables, only the first is answered (ARCHITECTURE 5.4.1).
 * mercurius would answer up to 50 mistakes, and each can repeat all that was
 * sent. One mistake is left to mercurius, so its answer cannot change.
 *
 * A variable that is null where null is not allowed is refused here too, in
 * GraphQL's words for a variable of that type. The types let it through when
 * the variable has a default. GraphQL would notice it only while it runs the
 * operation, and again for every item of a list: 2 KB of query made 16,720
 * mistakes.
 *
 * The rule must be the last one: a query that is wrong itself keeps its own
 * mistakes, and its variables are not looked at.
 *
 * Not a Fastify plugin, so it lives outside `src/server/plugins`, which
 * autoload evaluates at boot.
 */
export function firstWrongVariable(
  variables: Record<string, unknown> | null | undefined,
  operationName: string | undefined,
): ValidationRule {
  return (context) => {
    // No rule is told what the others found, so this one listens.
    let documentIsWrong = false;
    const report = context.reportError.bind(context);
    context.reportError = (error) => {
      documentIsWrong = true;
      report(error);
    };
    return {
      Document: {
        leave(document) {
          const operation = getOperationAST(document, operationName);
          if (documentIsWrong || !operation?.variableDefinitions) return;
          const { coerced, errors } = getVariableValues(
            context.getSchema(),
            operation.variableDefinitions,
            variables ?? {},
            { maxErrors: 1 },
          );
          if (errors) {
            // A second entry only says that there were more.
            if (errors.length > 1) report(errors[0]);
            return;
          }
          const wrong = context
            .getRecursiveVariableUsages(operation)
            .find(({ node, type, defaultValue }) => {
              if (!isNonNullType(type)) return false;
              const name = node.name.value;
              // Without a value, GraphQL takes the default of the place.
              // `$__proto__` never has a value: JavaScript loses it.
              return Object.hasOwn(coerced, name)
                ? coerced[name] === null
                : defaultValue === undefined;
            });
          if (!wrong) return;
          const { node, type } = wrong;
          report(
            new GraphQLError(
              `Variable "$${node.name.value}" of non-null type "${type}" must not be null.`,
              { nodes: node },
            ),
          );
        },
      },
    };
  };
}
