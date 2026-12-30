import { ASK_QUESTION_WORDS as WORDS } from './answer-question.schema';

const askQuestionSchema = `
  input AskQuestionPayload {
    "${WORDS.question}"
    question: String!
  }

  type Mutation {
    """${WORDS.operation}"""
    askQuestion(input: AskQuestionPayload!): NlQueryAnswer!
  }
`;

export default askQuestionSchema;
