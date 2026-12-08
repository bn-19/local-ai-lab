function explicitlyRequestsPicture(request) {
  if (/\b(?:draw up|sketch out|draw (?:a comparison|conclusions))\b/i.test(request)) return false;
  return /^(?:(?:please|can you|could you|i(?:'d| would) like (?:you )?to)\s+)*(?:(?:draw|illustrate|paint|sketch|render)\b|(?:make|create|generate|design)\s+(?:me\s+)?(?:an?\s+)?(?:[\w-]+\s+){0,3}(?:picture|image|painting|photo(?:graph)?|illustration|poster|portrait|logo|card)\b)/i.test(
    request,
  );
}
function looksLikePicture(request, allowSceneDescription) {
  if (!allowSceneDescription)
    return /^(?:an?\s+)?(?:watercolou?r|oil painting|photograph|photo|image|picture|portrait|illustration)\s+of\b/i.test(request);
  return (
    /\b(?:draw|illustrate|paint|sketch|render|photograph of|photo of|image of|picture of|watercolou?r|oil painting|studio portrait|product shot|digital illustration)\b/i.test(
      request,
    ) ||
    /\b(?:make|create|generate|design|give me)\b.{0,55}\b(?:picture|image|photograph|photo|illustration|poster|scene|portrait|artwork|icon|wallpaper|logo)\b/i.test(
      request,
    ) ||
    (/^(?:a|an)\s+.{4,}/i.test(request) &&
      !/\b(?:csv|e-?mail|reply|report|spreadsheet|question|analysis)\b/i.test(request))
  );
}
function looksLikeTrip(text) {
  if (/\b(?:e-?mail|reply|illustrat\w*|poster|picture|photograph|image)\b/i.test(text))
    return false;
  return (
    /\b(?:itinerar(?:y|ies)|(?:plan(?:ning)?|organize|build|make|design)\b.{0,48}\b(?:vacation|trip|visit|weekend)|(?:visiting|travel(?:ing|ling) to|trip to)\b.{0,75}\b(?:days?|weekend|see|visit)\b|(?:spend|spending)\b.{0,25}\bdays? in\b)/i.test(
      text,
    ) && !/^\s*(?:what is|define|research the history of)\b/i.test(text)
  );
}

function looksLikeResearch(text, includeOrdinaryQuestions) {
  return (
    /^(?:(?:please|can you|could you)\s+)*(?:research\b|(?:look|search|check|find)\b.{0,40}\b(?:online|web|sources|up)\b)/i.test(text) ||
    /\b(?:cite|with|using|include)\s+(?:your |reliable |public |primary )?sources\b/i.test(text) ||
    (includeOrdinaryQuestions && /^(?:what|when|who|where|why|how|which|is|are|did|does|do|was|were)\b/i.test(text))
  );
}
function asksForEmail(text) {
  return /\b(?:(?:draft|write|compose|send|revise|rewrite)\b.{0,45}\b(?:e-?mail|reply|message|note)|(?:reply|respond|write back|get back) to|let .{1,40} know)\b/i.test(text) ||
    /^(?:(?:please|can you|could you)\s+)*(?:e-?mail|reply|respond|write back|thank|tell (?:my|our|the) (?:team|manager|colleague))\b/i.test(text);
}
export function missingCapability(request) {
  const action = request.trim().replace(/^(?:(?:please|can you|could you|help me|i want (?:you )?to)\s+)+/i, '');
  if (/^(?:transcribe|listen to)\b.{0,80}\b(?:audio|recording|podcast|voice memo)\b/i.test(action))
    return 'This Mac workspace needs the transcript for that task. Paste it into the chat to work with the contents.';
  if (/^(?:generate|create|render|produce|make|record)\s+(?:me\s+)?(?:an?\s+|the\s+)?(?:short\s+|animated\s+)?(?:audio|video|mp3|mp4|soundtrack)\b/i.test(action) &&
      !/\b(?:script|outline|prompt|storyboard|plan|checklist|description|transcript)\b/i.test(action))
    return 'This workspace can help write a script or storyboard. Rendering audio or video needs a runner that is not installed in Local Lab.';
  return null;
}

// Choose a specialized runner only when the request calls for that capability.
export function conversationKind(request, available = { general: true, image: true, email: true, trip: true, research: true }) {
  const text = request.trim();
  if (available.general && missingCapability(text)) return 'general';
  if (available.image && explicitlyRequestsPicture(text)) return 'image';
  if (available.email && asksForEmail(text)) return 'email';
  if (available.trip && looksLikeTrip(text)) return 'trip';
  if (available.research && looksLikeResearch(text, !available.general)) return 'research';
  if (available.image && looksLikePicture(text, !available.general)) return 'image';
  return available.general ? 'general' : null;
}
