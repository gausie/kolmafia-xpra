// Polled by login.js's page. A separate script because KoLmafia runs one request per relay
// script at a time, and login.js is busy for the whole of a login.
// The password hash arrives as soon as KoL has given KoLmafia a session, well before the rest of
// the login (breakfast, login scripts) is done, and the game is usable from then.
// kolmafia-version writes the progress file while it downloads a version to switch to.
buffer progress = file_to_buffer("kolmafia-xpra-progress.json");
write('{"loggedIn":' + to_json(my_name() != "" && my_hash() != "")
  + ',"progress":' + (progress.length() == 0 ? "{}" : progress.to_string()) + '}');
