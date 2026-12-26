// Turns a recognized problem into words. The original message is always shown next to it.
import { Problem, serviceName } from './diagnose';

export type Translate = (key: string, ...args: string[]) => string;
export type Fix = 'find' | 'migrate' | 'openEnv';

export interface Explanation {
  title: string;
  body: string;
  fix?: Fix;
}

export interface Facts {
  /** Keys written in .env. */
  envKeys?: string[];
  django?: boolean;
  running?: boolean;
}

export function explain(problem: Problem, t: Translate, facts: Facts = {}): Explanation {
  const name = problem.name ?? '';
  switch (problem.kind) {
    case 'missingModule':
      return { title: t('{0} is not installed', name), body: t('The program imports it, but it is not in the venv.'), fix: 'find' };
    case 'removedModule':
      return { title: t('{0} is no longer part of Python', name), body: t('Update the package or the code that still uses it, or create the venv with an older Python.') };
    case 'localModule':
      return { title: t('Python cannot find {0}', name), body: t('It exists in this project, but not in a folder Python searches from here. Check the import path.') };
    case 'importName':
      return { title: t('{0} does not have what the code imports', name), body: t('The installed version may be older or newer than the code expects.') };
    case 'circularImport':
      return { title: t('An import was used before it finished loading'), body: t('Two files may be importing each other, or one of your files has the same name as a package.') };
    case 'port':
      return { title: problem.port ? t('Port {0} is in use', String(problem.port)) : t('The port is in use'), body: t('Another program is already listening on it.') };
    case 'envMissing':
      return facts.envKeys?.includes(name)
        ? { title: t('{0} is not set', name), body: t('It is in .env, but the program does not load that file. python-dotenv can do that with load_dotenv().'), fix: 'openEnv' }
        : { title: t('{0} is not set', name), body: t('The program needs this environment variable to start.'), fix: facts.envKeys ? 'openEnv' : undefined };
    case 'syntax':
      return { title: t('Python cannot read this code'), body: t('Look at this line and the one just before it.') };
    case 'fileMissing':
      return { title: t('{0} was not found', name), body: t('Relative paths start from the project folder, not from the folder of the Python file.') };
    case 'noTable':
      return facts.django
        ? { title: t('A database table is missing'), body: t('Migrations may not have been applied yet.'), fix: 'migrate' }
        : { title: t('A database table is missing'), body: t('Create the tables first, and check that the program uses the right database.') };
    case 'refused': {
      const service = serviceName(problem.port);
      return {
        title: service ? t('{0} is not answering', service) : t('A server the program needs is not answering'),
        body: problem.port ? t('Nothing accepts connections on port {0}. Check that it is running.', String(problem.port)) : t('Check that it is running and that the address is right.'),
      };
    }
    case 'noVersion':
      return { title: t('No matching version of {0}', name || 'PyPI'), body: t('Check the name and the version number.') };
    case 'pythonVersion':
      return { title: name ? t('{0} does not support this Python', name) : t('A package does not support this Python'), body: t('Choose another version of the package, or create the venv with another Python.') };
    case 'conflict':
      return { title: t('These versions do not fit together'), body: t('Two packages need different versions of the same package. Loosen one of the limits.') };
    case 'build':
      return { title: name ? t('{0} could not be built', name) : t('A package could not be built'), body: t('There is no ready-made file for this Python and system, and compiling it failed. Another version, or an older Python, often helps.') };
    case 'offline':
      return { title: t('The package server could not be reached'), body: t('Check your connection, VPN or proxy settings.') };
    case 'diskFull':
      return { title: t('The disk is full'), body: t('Free some space and try again.') };
    default:
      return { title: facts.running ? t('An error occurred in the running program') : t('The program stopped with an error'), body: '' };
  }
}
