import Interview from '../models/Interview.model.js';
import { askGemini } from './gemini.service.js';
import { parseGeminiJSON } from '../utils/prompts.utils.js';
import { GENERATE_QUESTIONS_PROMPT, INTERVIEW_GREETING_PROMPT, FOLLOW_UP_PROMPT, FEEDBACK_PROMPT, EVALUATE_CODE_PROMPT, buildConversationHistory } from '../constants/prompts.js';

export const startInterview = async (userId, role, resumeText, candidateName, totalQuestions = 5) => {
  try {
    const questionPrompt = GENERATE_QUESTIONS_PROMPT(role, resumeText, totalQuestions);
    const questions = await askGemini(questionPrompt);
    const parsedQuestions = parseGeminiJSON(questions);

    const greeting = await askGemini(INTERVIEW_GREETING_PROMPT(role, candidateName));

    const interview = new Interview({
      userId,
      role,
      resumeText,
      totalQuestions,
      questions: parsedQuestions,
      messages: [
        {
          role: 'interviewer',
          content: greeting,
        },
      ],
    });

    await interview.save();

    return {
      interviewId: interview._id,
      greeting,
      firstQuestion: parsedQuestions[0],
    };
  } catch (error) {
    console.error('Error starting interview:', error);
    throw error;
  }
};

export const submitAnswer = async (interviewId, userId, answer) => {
  try {
    const interview = await Interview.findOne({ _id: interviewId, userId });
    if (!interview) {
      const error = new Error('Interview not found');
      error.statusCode = 404;
      throw error;
    }

    if (interview.status !== 'in_progress') {
      const error = new Error('This interview has already ended');
      error.statusCode = 400;
      throw error;
    }

    interview.messages.push({
      role: 'candidate',
      content: answer,
    });

    const currentQuestionIndex = interview.currentQuestion;
    if (currentQuestionIndex < interview.questions.length - 1) {
      const conversationHistory = buildConversationHistory(interview.messages);
      const nextQuestion = interview.questions[currentQuestionIndex + 1];

      const followUp = await askGemini(
        FOLLOW_UP_PROMPT(interview.role, conversationHistory, nextQuestion.text)
      );

      interview.messages.push({
        role: 'interviewer',
        content: followUp,
      });

      interview.messages.push({
        role: 'interviewer',
        content: nextQuestion.text,
      });

      interview.currentQuestion = currentQuestionIndex + 1;
    }

    await interview.save();

    const nextQuestionData = interview.currentQuestion < interview.questions.length 
      ? interview.questions[interview.currentQuestion]
      : null;

    return {
      interviewId: interview._id,
      nextQuestion: nextQuestionData,
      questionIndex: interview.currentQuestion,
      totalQuestions: interview.totalQuestions,
    };
  } catch (error) {
    console.error('Error submitting answer:', error);
    throw error;
  }
};

export const submitCode = async (interviewId, userId, code, language) => {
  try {
    const interview = await Interview.findOne({ _id: interviewId, userId });
    if (!interview) {
      const error = new Error('Interview not found');
      error.statusCode = 404;
      throw error;
    }

    const currentQuestion = interview.questions[interview.currentQuestion];
    if (!currentQuestion.isCodeQuestion) {
      const error = new Error('Current question is not a code question');
      error.statusCode = 400;
      throw error;
    }

    const evaluationPrompt = EVALUATE_CODE_PROMPT(
      currentQuestion.text,
      code,
      language,
      currentQuestion.codeType
    );

    const evaluationResponse = await askGemini(evaluationPrompt);
    const evaluation = parseGeminiJSON(evaluationResponse);

    interview.codeSubmissions.push({
      questionIndex: interview.currentQuestion,
      language,
      code,
      evaluation,
    });

    await interview.save();

    return evaluation;
  } catch (error) {
    console.error('Error submitting code:', error);
    throw error;
  }
};

export const endInterview = async (interviewId, userId) => {
  const interview = await Interview.findOne({ _id: interviewId, userId });
  if (!interview) {
    const error = new Error('Interview not found');
    error.statusCode = 404;
    throw error;
  }

  if (interview.status === 'completed' && interview.feedback) {
    return {
      interviewId: interview._id,
      feedback: interview.feedback,
      overallScore: interview.overallScore,
    };
  }

  const conversationHistory = buildConversationHistory(interview.messages);

  let codeSubmissionsSummary = '';
  if (interview.codeSubmissions.length > 0) {
    codeSubmissionsSummary = interview.codeSubmissions
      .map((sub, i) => `Submission ${i + 1} (${sub.language}):\n${sub.code}\nEvaluation: ${JSON.stringify(sub.evaluation)}`)
      .join('\n\n');
  }

  const feedbackPrompt = FEEDBACK_PROMPT(interview.role, conversationHistory, codeSubmissionsSummary);
  const feedbackResponse = await askGemini(feedbackPrompt);
  const feedback = parseGeminiJSON(feedbackResponse);

  interview.feedback = feedback;
  interview.overallScore = feedback.overallScore || 0;
  interview.status = 'completed';
  await interview.save();

  return {
    interviewId: interview._id,
    feedback,
    overallScore: feedback.overallScore,
  };
};

export const getInterviewById = async (interviewId, userId) => {
  const interview = await Interview.findOne({ _id: interviewId, userId }).select('-__v');
  if (!interview) {
    const error = new Error('Interview not found');
    error.statusCode = 404;
    throw error;
  }
  return interview;
};